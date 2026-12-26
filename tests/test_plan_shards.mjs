// suite: CI shards (tests/plan_shards.mjs balances the suites over parallel jobs by recorded duration)
// layer: L2
// budget: 65 DS-1858 (53 CPU s at p90 over 28 CI runs, 2026-12-20 to 12-22)
// tests/plan_shards.mjs on fixture durations, then on this repo's suites and tests/suite_durations.json.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plan, matrix, describe, durationsFromLog, readDurations, chooseDurations, mergeDurations, localGate, dropLocal, NEVER_LOCAL, SHARDS, ARTIFACT } from './plan_shards.mjs';
import { CONTEXT, describe as gateDescription, gateItems } from '../desk/bin/local-gate.mjs';
import { parseWorkflow, jobSteps, mapping, unquote } from '../desk/bin/workflow-yaml.mjs';
import { repoMap } from './scope_sections.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const R = join(dirname(fileURLToPath(import.meta.url)), '..');
const every = (p) => p.shards.flatMap((x) => x.suites).sort();
const slowest = (p) => Math.max(...p.shards.map((x) => x.seconds));
const bound = (p) => p.total / p.shards.length + p.longest;

// ---- fixture durations -------------------------------------------------------------------------
const secs = { 'test_a.sh': 370, 'test_b.sh': 310, 'test_c.sh': 200, 'test_d.mjs': 90, 'test_e.mjs': 85, 'test_f.sh': 70, 'test_g.mjs': 45, 'test_h.sh': 30, 'test_i.mjs': 5, 'test_j.mjs': 1 };
const names = Object.keys(secs);
const p = plan(names, secs, 3);
t('AC2 every suite is in exactly one shard', every(p), [...names].sort());
t('AC2 three shards', p.shards.map((x) => x.shard), [1, 2, 3]);
t('AC2 each shard predicts the sum of its suites', p.shards.map((x) => x.seconds === x.suites.reduce((s, n) => s + secs[n], 0)), [true, true, true]);
t('AC2 the slowest shard is within the even split plus the longest suite', [p.total, p.longest, slowest(p) <= bound(p)], [1206, 370, true]);
t('AC2 longest first into the least-loaded shard', p.shards.map((x) => x.suites), [['test_a.sh', 'test_g.mjs'], ['test_b.sh', 'test_f.sh', 'test_i.mjs', 'test_j.mjs'], ['test_c.sh', 'test_d.mjs', 'test_e.mjs', 'test_h.sh']]);
const lines = describe(p).split('\n');
t('AC2 the log names each shard, its predicted minutes and its suites', lines.slice(1), ['shard 1/3: 6.9 min predicted: test_a.sh test_g.mjs', 'shard 2/3: 6.4 min predicted: test_b.sh test_f.sh test_i.mjs test_j.mjs', 'shard 3/3: 6.8 min predicted: test_c.sh test_d.mjs test_e.mjs test_h.sh']);
t('AC2 and the totals it was planned against', lines[0], '3 shard(s), 20.1 min in all, even split 6.7 min, longest suite 6.2 min');
// A skewed set where one suite is most of the run: the bound still holds.
const skew = { 'test_big.sh': 1000, ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`test_s${i}.sh`, i + 1])) };
for (const n of [2, 6, 8]) { const q = plan(Object.keys(skew), skew, n); t(`AC2 bound holds at ${n} shards on a skewed set`, slowest(q) <= bound(q), true); }

// ---- DS-927 AC2: a shard that runs j suites at once is j lanes -----------------------------------
const lanes = plan(names, secs, 2, 3);
const longest2 = ['test_a.sh', 'test_b.sh'];
t('DS-927 AC2 every suite is in exactly one shard of 2 x 3 lanes', [lanes.shards.length, lanes.lanes, every(lanes)], [2, 6, [...names].sort()]);
t('DS-927 AC2 the two longest suites are in different shards', longest2.map((s) => lanes.shards.findIndex((x) => x.suites.includes(s))), [0, 1]);
t('DS-927 AC2 a shard predicts its slowest lane, not the sum of its suites', lanes.shards.map((x) => x.seconds), [370, 310]);
t('DS-927 AC2 the log says how many lanes', describe(lanes).split('\n')[0], '2 shard(s) of 3 lanes each, 20.1 min in all, even split 3.4 min, longest suite 6.2 min');
const zero = plan(['test_a.sh', 'test_b.sh', 'test_c.sh'], { 'test_a.sh': 30, 'test_b.sh': 0, 'test_c.sh': 0 }, 3, 3);
t('DS-927 AC2 suites recorded at 0 s still give every shard a suite', zero.shards.map((x) => x.suites), [['test_a.sh'], ['test_b.sh'], ['test_c.sh']]);
for (const [n, j] of [[2, 3], [6, 3], [8, 2]]) { const q = plan(Object.keys(skew), skew, n, j); t(`DS-927 AC2 slowest shard within the even split over lanes plus the longest suite at ${n} x ${j}`, slowest(q) <= q.total / q.lanes + q.longest, true); }

// ---- AC3: a suite with no recorded duration ------------------------------------------------------
const q = plan([...names, 'test_new.sh'], secs, 3);
t('AC3 a suite with no duration is still planned', every(q).includes('test_new.sh'), true);
t('DS-927 AC4 at the 75th percentile of the recorded durations, and named', [q.guess, q.unknown], [172.5, ['test_new.sh']]);
t('DS-927 AC4 the 75th percentile is of every recorded suite, not only those planned', plan(['test_j.mjs', 'test_new.sh'], secs, 2).guess, 172.5);
t('AC3 the log says which suites had no duration', describe(q).split('\n').at(-1), 'no recorded duration, planned at 2.9 min each: test_new.sh');
const none = plan(['test_x.sh', 'test_y.sh'], {}, 6);
t('AC3 with no durations at all, every suite still runs', [none.shards.length, every(none)], [2, ['test_x.sh', 'test_y.sh']]);

// ---- AC4: a few suites ---------------------------------------------------------------------------
const few = plan(['test_c.sh', 'test_j.mjs'], secs, 6);
t('AC4 fewer suites than shards gives one shard per suite', few.shards.map((x) => x.suites), [['test_c.sh'], ['test_j.mjs']]);
t('a suite named twice runs once', every(plan(['test_c.sh', 'test_c.sh'], secs, 6)), ['test_c.sh']);
t('no suites gives no shards', plan([], secs, 6).shards.length, 0);
t('the matrix: shard, of, suites and the one shard that runs the hook self-test', matrix(few), { include: [{ shard: 1, of: 2, suites: 'test_c.sh', hook: true }, { shard: 2, of: 2, suites: 'test_j.mjs', hook: false }] });

// ---- a suite given a shard to itself -------------------------------------------------------------
const solo = plan(names, secs, 3, 3, ['test_c.sh', 'test_absent.sh']);
t('alone: it takes one of the n shards, the last, and no other suite joins it', [solo.shards.map((x) => x.shard), solo.shards.at(-1).suites, solo.shards.at(-1).seconds], [[1, 2, 3], ['test_c.sh'], 200]);
t('alone: every suite still runs once, and one not chosen is not added', every(solo), [...names].sort());
t('alone: the log still counts each shard\'s lanes', describe(solo).split('\n')[0], '3 shard(s) of 3 lanes each, 20.1 min in all, even split 2.2 min, longest suite 6.2 min');
t('alone: with nothing else chosen it is the whole plan', plan(['test_c.sh'], secs, 6, 3, ['test_c.sh']).shards.map((x) => [x.shard, x.suites]), [[1, ['test_c.sh']]]);

// ---- suites a desk/local-gate status from desk's App passed on this tree -------------------------
const TREE = 'a'.repeat(40);
const app = { login: 'desk-gate[bot]', id: 901, type: 'Bot' };
const appIdOf = (slug) => (slug === 'desk-gate' ? 77 : 5);
// The description desk/bin/local-gate.mjs posts for §4 Local gate attestation items naming suites.
const posted = (...names) => gateDescription(TREE, gateItems(names.map((n) => `${n} = bash tests/run.sh`)).map((i) => i.suite)).description;
const st = (over = {}) => ({ context: CONTEXT, state: 'success', description: posted('test-a-sh', 'test-b-sh'), creator: app, created_at: '2026-12-07T10:00:00Z', ...over });
const gate = (statuses, over = {}) => localGate({ context: CONTEXT, statuses, tree: TREE, botId: '901', appId: '77', appIdOf, ...over });
const chosen = ['test_a.sh', 'test_b.sh', 'test_c.sh', 'test_lint.sh'];
const g1 = gate([st(), { context: 'other', state: 'success', creator: app }]);
t('DS-1365 AC1 the App\'s status on this tree leaves its suites out', dropLocal(chosen, g1), { run: ['test_c.sh', 'test_lint.sh'], local: ['test_a.sh', 'test_b.sh'] });
t('DS-1365 AC1 and says whose status it was', g1.why, 'desk/local-gate from desk-gate[bot] on tree aaaaaaaaa');
const byOther = [
  st({ creator: { login: 'bigbenjoman', id: 901, type: 'User' } }),
  st({ creator: { login: 'desk-gate[bot]', id: 902, type: 'Bot' } }),
  st({ creator: { login: 'other-app[bot]', id: 901, type: 'Bot' } }),
];
t('DS-1365 AC2 a status from a user, another bot id, or a bot of another App counts for nothing', byOther.map((s) => gate([s]).suites), [[], [], []]);
t('DS-1365 AC2 a newer status from another identity overrides the App\'s', gate([st(), st({ created_at: '2026-12-07T11:00:00Z', creator: { login: 'x', id: 1, type: 'User' } })]).suites, []);
t('DS-1365 AC2 a newer failure (a revoke) overrides the App\'s success', gate([st({ state: 'failure', created_at: '2026-12-07T11:00:00Z' }), st()]).suites, []);
t('DS-1365 AC2 with the App\'s ids unset, nothing counts', [gate([st()], { botId: '' }).suites, gate([st()], { appId: undefined }).suites], [[], []]);
t('DS-1365 AC3 a status for another tree counts for nothing', gate([st({ description: `tree=${'b'.repeat(40)} suites=test_a.sh` })]), { suites: [], why: 'the desk/local-gate status is for tree bbbbbbbbb, not the tree tested here (aaaaaaaaa)' });
t('DS-1365 AC3 nor one that does not read as tree= suites=', gate([st({ description: 'suites=test_a.sh' })]).suites, []);
const g4 = gate([st({ description: posted('test-lint-sh', 'test-stitch-mjs', 'test-design-mjs', 'test-c-sh') })]);
t('DS-1365 AC4 the lint and browser suites run whatever the status lists', dropLocal([...chosen, 'test_stitch.mjs', 'test_design.mjs'], g4), { run: ['test_a.sh', 'test_b.sh', 'test_lint.sh', 'test_stitch.mjs', 'test_design.mjs'], local: ['test_c.sh'] });
// The suites never trusted are the ones the shard job needs the machine's tools for.
const wf = parseWorkflow(readFileSync(join(R, '.github/workflows/tests.yml'), 'utf8'));
const steps = (id) => jobSteps(wf.jobs.find((j) => j.id === id) ?? { keys: {} });
const named = (n) => (s) => s.name && unquote(s.name.value) === n;
const text = (k) => [k?.value ?? '', ...(k?.block ?? []).map((l) => l.text)].join('\n');
const installsFor = (n) => [...(wf.jobs.flatMap((j) => jobSteps(j)).find(named(n))?.if?.value ?? '').matchAll(/'(test_[^']+)'/g)].map((m) => m[1]);
const playwright = installsFor("Install desk's Playwright");
const cfnLint = installsFor('Install cfn-lint');
t('DS-1365 AC4 NEVER_LOCAL is the lint suite and every suite the shards install Playwright or cfn-lint for', [playwright.length > 0, cfnLint.length > 0, [...NEVER_LOCAL].sort()], [true, true, ['test_lint.sh', ...playwright, ...cfnLint].sort()]);
// AC5: of the plan job's steps, only the shard plan reads the status.
const planSteps = steps('plan');
t('DS-1365 AC5 only "Plan the shards" reads the status; the static checks, prose baseline, line counts and bash 3.2 steps do not',
  [planSteps.filter((s) => text(s.run).includes('--local-gate')).map((s) => unquote(s.name.value)), ['Static checks', 'The prose baseline does not grow', 'The script line counts do not rise', 'Plan the bash 3.2 shards', 'Shell scripts under bash 3.2'].filter((n) => !planSteps.some(named(n)))],
  [['Plan the shards'], []]);
// AC6: the step's own script, run with node standing in to print its arguments, for each event.
const shardPlan = planSteps.find(named('Plan the shards')) ?? {};
const env = mapping(shardPlan.env?.block ?? []);
const script = (shardPlan.run?.block ?? []).map((l) => l.text).join('\n');
const argsOn = (event, suites = 'test_lint.sh') => spawnSync('bash', ['-c', `node() { printf '%s\\n' "$@"; }\n${script}`], { encoding: 'utf8', env: { ...process.env, EVENT: event, HEAD_SHA: 'd'.repeat(40), SUITES: suites } }).stdout.split('\n');
const onPr = argsOn('pull_request');
t('DS-1365 AC6 the step passes its pull request head to --local-gate, and a push passes no --local-gate',
  [env.EVENT?.value, env.HEAD_SHA?.value, onPr[onPr.indexOf('--local-gate') + 1], argsOn('push').includes('--local-gate')],
  ['${{ github.event_name }}', '${{ github.event.pull_request.head.sha }}', 'd'.repeat(40), false]);
const onPush = argsOn('push', 'test_lint.sh test_compare_pass_full_1.sh test_compare_pass_full_2.sh test_compare_pass_full_3.sh');
const onPushLint = argsOn('push');
t('a push gives each part of the full compare_pass replay a shard to itself, in 8 shards, and a pull request, where the parts skip, does not',
  [onPush[onPush.indexOf('--alone') + 1], onPush[onPush.indexOf('--shards') + 1], onPr.includes('--alone'), onPr.includes('--shards')],
  ['test_compare_pass_full_1.sh test_compare_pass_full_2.sh test_compare_pass_full_3.sh', '8', false, false]);
t('a push whose suites leave out the replay parts keeps the usual shard count', onPushLint.includes('--shards'), false);

// ---- a run's log -> durations --------------------------------------------------------------------
const log = [
  'shard 1/2\tRun tests\t2026-11-16T05:11:22.9670553Z == attribution hook self-test',
  'shard 1/2\tRun tests\t2026-11-16T05:11:24.2809089Z == alpha (first)',
  'shard 2/2\tRun tests\t2026-11-16T05:11:25.0000000Z == gamma',
  'shard 1/2\tRun tests\t2026-11-16T05:11:30.0000000Z ok  something == not a start',
  'shard 1/2\tRun tests\t2026-11-16T05:12:46.8834522Z == beta',
  'shard 2/2\tRun tests\t2026-11-16T05:13:05.4000000Z FAILURES above (3 checks passed)',
  'shard 1/2\tRun tests\t2026-11-16T05:12:56.5134509Z all passed: 9 checks',
].join('\n');
const labels = new Map([['alpha (first)', 'test_alpha.sh'], ['beta', 'test_beta.mjs'], ['gamma', 'test_gamma.sh']]);
const got = durationsFromLog(log, (l) => labels.get(l));
t('a log gives each suite its seconds, job by job', got.seconds, { 'test_alpha.sh': 83, 'test_gamma.sh': 100, 'test_beta.mjs': 10 });
t('a label no suite has is reported', got.unmatched, ['attribution hook self-test']);
const par = [
  'shard 1/1\tRun tests\t2026-11-16T05:15:00.0000000Z == alpha (first)',
  'shard 1/1\tRun tests\t2026-11-16T05:15:00.0000000Z ok: 4',
  'shard 1/1\tRun tests\t2026-11-16T05:15:00.0000000Z took: 140 s',
  'shard 1/1\tRun tests\t2026-11-16T05:15:01.0000000Z == beta',
  'shard 1/1\tRun tests\t2026-11-16T05:15:01.0000000Z took: 0 s',
  'shard 1/1\tRun tests\t2026-11-16T05:15:01.0000000Z all passed: 9 checks',
].join('\n');
t('a run.sh -j log gives each suite its own took: seconds, not the gap between reports', durationsFromLog(par, (l) => labels.get(l)).seconds, { 'test_alpha.sh': 140, 'test_beta.mjs': 1 });
t('one job\'s raw log reads too',durationsFromLog('2026-11-16T05:11:24Z == beta\n2026-11-16T05:11:24.2Z all passed: 1 checks', (l) => labels.get(l)).seconds, { 'test_beta.mjs': 1 });

// ---- this repo -----------------------------------------------------------------------------------
const suites = repoMap(R).suites.map((s) => s.file);
const rec = readDurations();
t('the recorded durations name only suites that exist', Object.keys(rec).filter((k) => !suites.includes(k)), []);
const real = plan(suites, rec, SHARDS);
t('AC1 every suite, once, in 6 to 8 shards', [SHARDS >= 6 && SHARDS <= 8, real.shards.length, every(real).length, new Set(every(real)).size], [true, SHARDS, suites.length, suites.length]);
t('AC2 the repo plan is within the bound', slowest(real) <= bound(real), true);
const cli = (...a) => spawnSync(process.execPath, [join(R, 'tests/plan_shards.mjs'), ...a], { encoding: 'utf8' });
const T = scratch('desk-shards-');
try {
  const out = join(T, 'out');
  writeFileSync(out, '');
  const gh = spawnSync(process.execPath, [join(R, 'tests/plan_shards.mjs'), '--suites', 'test_lint.sh tests/test_batch_e2e.sh', '--github-output'], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out } });
  const m = JSON.parse(readFileSync(out, 'utf8').replace(/^matrix=/, ''));
  t('cli --github-output prints the plan and writes the matrix', [gh.status, /^shard 1\/2: .* predicted: test_batch_e2e\.sh$/m.test(gh.stdout), m.include.map((x) => x.suites)], [0, true, ['test_batch_e2e.sh', 'test_lint.sh']]);
  const { DESK_APP_ID: _a, DESK_APP_BOT_ID: _b, ...bare } = process.env;
  const noApp = spawnSync(process.execPath, [join(R, 'tests/plan_shards.mjs'), '--suites', 'test_lint.sh test_ci.mjs', '--local-gate', 'c'.repeat(40)], { encoding: 'utf8', env: bare });
  t('DS-1365 AC2 the CLI with no App configured plans every chosen suite and says why', [noApp.status, noApp.stdout.split('\n')[1], /test_ci\.mjs/.test(noApp.stdout.split('\n').slice(2).join('\n'))], [0, 'every chosen suite runs: no desk App is configured (the DESK_APP_ID and DESK_APP_BOT_ID repo variables)', true]);
  const whole = JSON.parse(cli('--json').stdout);
  t('cli with no flags plans every suite into SHARDS shards', [whole.shards.length, whole.shards.flatMap((x) => x.suites).length], [SHARDS, suites.length]);
  t('cli --shards overrides the count', JSON.parse(cli('--shards', '2', '--json').stdout).shards.length, 2);
  const held = JSON.parse(cli('--alone', 'test_compare_pass.sh', '--jobs', '3', '--json').stdout);
  t('cli --alone keeps SHARDS shards, one holding that suite only, with every suite still run', [held.shards.length, held.shards.at(-1).suites, held.shards.flatMap((x) => x.suites).length], [SHARDS, ['test_compare_pass.sh'], suites.length]);
  t('cli refuses a name that is no suite, no suites, or a bad count', [cli('--suites', 'test_nope.sh').status, cli('--suites', '').status, cli('--shards', '0', '--suites', 'test_lint.sh').status, cli('--jobs', '0', '--suites', 'test_lint.sh').status], [2, 2, 2, 2]);

  // ---- DS-927 AC2, AC3: main's durations artifact, else the committed file ------------------------
  const art = join(T, 'art.json');
  writeFileSync(art, JSON.stringify({ seconds: { 'test_lint.sh': 5, 'test_ci.mjs': 900 }, cpu: { 'test_lint.sh': 3, 'test_ci.mjs': 2 } }));
  const fromArt = cli('--suites', 'test_lint.sh test_ci.mjs', '--shards', '1', '--durations', art);
  t('DS-927 AC2 a plan from main\'s artifact says so, and uses its seconds', [fromArt.status, fromArt.stdout.split('\n')[0], /^shard 1\/1: 15\.1 min predicted/m.test(fromArt.stdout)], [0, `planned from main's ${ARTIFACT} artifact (2 suites)`, true]);
  const noArt = cli('--suites', 'test_lint.sh', '--durations', join(T, 'none.json'));
  t('DS-927 AC3 with no artifact fetched, it plans from the committed file and says so', [noArt.status, noArt.stdout.split('\n')[0]], [0, `planned from the committed tests/suite_durations.json: no ${ARTIFACT} artifact from main could be fetched`]);
  t('DS-927 AC3 the committed durations are the ones read then', chooseDurations(join(T, 'none.json')).seconds, rec);
  writeFileSync(join(T, 'empty.json'), '{"seconds":{}}');
  t('DS-927 AC3 an artifact with no suites counts as none', chooseDurations(join(T, 'empty.json')).seconds, rec);

  // ---- DS-927 AC1: each shard's durations merge into the artifact --------------------------------
  const D = join(T, 'results'); mkdirSync(D);
  writeFileSync(join(D, 'durations-1.json'), '{"seconds":{"test_b.sh":4},"cpu":{"test_b.sh":1.5}}\n');
  t('DS-927 AC1 a shard with no durations file records nothing', mergeDurations(D, 2), { missing: [2] });
  writeFileSync(join(D, 'durations-2.json'), '{"seconds":{"test_a.mjs":7},"cpu":{"test_a.mjs":6.25}}\n');
  const outFile = join(T, 'merged', 'suite_durations.json');
  const merged = cli('--merge', D, '--of', '2', '--out', outFile);
  t('DS-927 AC1 every shard\'s durations merge into one file of seconds and CPU seconds', [merged.status, JSON.parse(readFileSync(outFile, 'utf8'))], [0, { seconds: { 'test_a.mjs': 7, 'test_b.sh': 4 }, cpu: { 'test_a.mjs': 6.25, 'test_b.sh': 1.5 } }]);
  t('DS-927 AC1 and a plan reads that file back', chooseDurations(outFile).seconds, { 'test_a.mjs': 7, 'test_b.sh': 4 });
  const partial = join(T, 'partial', 'x.json');
  t('DS-927 AC1 with a shard missing, --merge writes nothing', [cli('--merge', D, '--of', '3', '--out', partial).status, existsSync(partial)], [0, false]);

  // ---- DS-927 AC2: fetching main's newest artifacts, through a stub gh whose run 40 has none ----------
  const fetching = (runs) => {
    const bin = join(T, `gh-${runs.length}`); const dir = join(T, `fetched-${runs.length}`); mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh
if [ "$2" = list ]; then echo '${JSON.stringify(runs.map((databaseId) => ({ databaseId })))}'; exit 0; fi
[ "$3" != 40 ] || exit 1
mkdir -p "$7"; new=; [ "$3" -lt 20 ] || new=',"test_new.sh":5'
echo "{\\"seconds\\":{\\"test_a.sh\\":$3},\\"cpu\\":{\\"test_a.sh\\":$3$new}}" > "$7/suite_durations.json"
`, { mode: 0o755 });
    const r = spawnSync(process.execPath, [join(R, 'tests/plan_shards.mjs'), '--fetch', dir], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const read = (f) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), 'utf8')) : null);
    return { status: r.status, last: r.stdout.trim().split('\n').at(-1), seconds: read('suite_durations.json')?.seconds, cpu: read('suite_cpu.json') };
  };
  const some = fetching([40, 30, 20, 10]);
  t('DS-927 AC2 fetch takes the newest push run on main that has the artifact', [some.status, some.last, some.seconds], [0, `fetched the ${ARTIFACT} artifact of run 30 on main`, { 'test_a.sh': 30 }]);
  t('DS-1958 a suite\'s recorded CPU is its median over the runs fetched, and one fewer than three of them recorded has none', some.cpu, { 'test_a.sh': 20 });
  t('DS-927 AC3 and finds none when no run has it', fetching([40]), { status: 0, last: `no ${ARTIFACT} artifact in the last 10 push runs on main`, cpu: {} });
  t('DS-1958 the median is of five runs at most', fetching([95, 90, 85, 80, 75, 10, 5]).cpu['test_a.sh'], 85);

  // ---- the recorded CPU a shard is given ----------------------------------------------------------
  t('DS-1958 the matrix gives a shard its suites\' recorded CPU in milliseconds, and none where none is recorded', matrix(few, { 'test_c.sh': 12.3456, 'test_z.sh': 9 }).include.map((x) => x.cpu), ['test_c.sh=12346', undefined]);
  const cpuFile = join(T, 'suite_cpu.json'); writeFileSync(cpuFile, '{"test_lint.sh":140.5}');
  writeFileSync(out, '');
  const withCpu = spawnSync(process.execPath, [join(R, 'tests/plan_shards.mjs'), '--suites', 'test_lint.sh', '--cpu', cpuFile, '--github-output'], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out } });
  t('DS-1958 cli --cpu puts it in the matrix', [withCpu.status, JSON.parse(readFileSync(out, 'utf8').replace(/^matrix=/, '')).include[0].cpu], [0, 'test_lint.sh=140500']);
  const noCpu = cli('--suites', 'test_lint.sh', '--cpu', join(T, 'none.json'));
  t('DS-1958 with none to read the plan still goes ahead, and says so', [noCpu.status, noCpu.stdout.split('\n')[0]], [0, 'no recorded CPU from main could be read: a slow runner is not allowed for']);
  const runStep = steps('shard').find(named('Run tests')) ?? {};
  t('DS-1958 the plan step reads the fetched CPU, and the shard passes its own to run.sh', [onPr[onPr.indexOf('--cpu') + 1].endsWith('/durations/suite_cpu.json'), mapping(runStep.env?.block ?? []).DESK_SUITE_CPU?.value], [true, '${{ matrix.cpu }}']);

  // ---- tests/run.sh's flag for every shard but the first ------------------------------------------
  const run = spawnSync('bash', [join(R, 'tests/run.sh'), '--no-hook-test', 'test_review_verdict.mjs'], { encoding: 'utf8' });
  t('run.sh --no-hook-test runs the named suite without the hook self-test', [run.status, (run.stdout.match(/^== /gm) ?? []).length, /attribution hook/.test(run.stdout)], [0, 1, false]);

  // ---- tests/run.sh -j: suites at once -----------------------------------------------------------
  // A copy of run.sh with three suites that log their start and end. With MEET set, test_a.sh passes
  // only if test_c.sh starts while it is still running; test_b.sh fails.
  const S = join(T, 'repo', 'tests'); mkdirSync(join(S, 'lib'), { recursive: true });
  for (const f of ['run.sh', 'suite_env.sh', 'lib/automount_path.sh']) writeFileSync(join(S, f), readFileSync(join(R, 'tests', f)));
  const log = (x, body) => writeFileSync(join(S, `test_${x}.sh`), `echo "start ${x}" >> "$LOG"\n${body}\necho "end ${x}" >> "$LOG"\n`);
  log('a', 'echo "ok a1"\nif [ -n "${MEET:-}" ]; then i=0; while [ ! -f "$MEET/c" ] && [ $i -lt 150 ]; do sleep 0.1; i=$((i + 1)); done\n  if [ -f "$MEET/c" ]; then echo "ok a met c"; else echo "FAIL a ran alone"; fi; fi\necho "ok a2"');
  log('b', 'echo "ok b1"; echo "FAIL b broke"; echo "b says why"');
  log('c', '[ -z "${MEET:-}" ] || : > "$MEET/c"; echo "ok c1"');
  const runJ = (args, meet) => {
    const L = join(T, `log-${args.join('')}`); writeFileSync(L, '');
    const env = { ...process.env, LOG: L, ...(meet ? { MEET: mkdtempSync(join(T, 'meet-')) } : {}) };
    const r = spawnSync('bash', [join(S, 'run.sh'), '--no-hook-test', ...args], { encoding: 'utf8', env });
    const blocks = Object.fromEntries(r.stdout.split(/\n(?=== )/).slice(1).map((b) => [b.split('\n')[0].slice(3), b]));
    return { ...r, blocks, log: readFileSync(L, 'utf8').trim().split('\n') };
  };
  const j3 = runJ(['-j', '3'], true);
  t('AC1 run.sh -j 3 runs the suites at once', [/ok: 3\n/.test(j3.blocks['test_a.sh'] ?? ''), j3.log.indexOf('start c') < j3.log.indexOf('end a')], [true, true]);
  t('AC1 and reports each in one piece, in name order', [Object.keys(j3.blocks), /FAIL b broke\nb says why/.test(j3.blocks['test_b.sh'] ?? ''), /b says why/.test(j3.blocks['test_a.sh'] + j3.blocks['test_c.sh'])], [['test_a.sh', 'test_b.sh', 'test_c.sh'], true, false]);
  t('AC1 a failure still fails the run and names its suite', [j3.status, /^failed suites: test_b\.sh$/m.test(j3.stdout), /^FAILURES above \(5 checks passed\)$/m.test(j3.stdout)], [1, true, true]);
  const j1 = runJ(['-j', '1'], false);
  // test_b.sh runs twice: a failed suite gets one retry.
  t('AC2 run.sh -j 1 runs them one after another, in the same order', [j1.log, Object.keys(j1.blocks), j1.status, /^failed suites: test_b\.sh$/m.test(j1.stdout)], [['start a', 'end a', 'start b', 'end b', 'start b', 'end b', 'start c', 'end c'], ['test_a.sh', 'test_b.sh', 'test_c.sh'], 1, true]);
  t('-j takes -jN too, and refuses a count that is not a whole number from 1', [runJ(['-j2', 'test_c.sh'], false).status, ...['0', 'x', ''].map((n) => spawnSync('bash', [join(S, 'run.sh'), '-j', n], { encoding: 'utf8' }).status)], [0, 2, 2, 2]);
  // A TERM to run.sh -j stops the running suites before run.sh exits: a lock held around it is never
  // released while a suite still runs. test_slow.sh writes its pid, then runs for up to 10 s.
  const S2 = join(T, 'stop', 'tests'); mkdirSync(join(S2, 'lib'), { recursive: true });
  for (const f of ['run.sh', 'suite_env.sh', 'lib/automount_path.sh']) writeFileSync(join(S2, f), readFileSync(join(R, 'tests', f)));
  writeFileSync(join(S2, 'test_slow.sh'), 'echo $$ > "$PIDF"; i=0; while [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done; echo "ok slow"\n');
  const pidf = join(T, 'slow.pid');
  const stop = spawnSync('bash', ['-c', 'bash "$1" --no-hook-test -j 2 test_slow.sh >/dev/null & r=$!; i=0; while [ ! -s "$PIDF" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done; kill -TERM $r; wait $r; echo "rc $?"; if kill -0 "$(cat "$PIDF")" 2>/dev/null; then echo "suite alive"; else echo "suite gone"; fi', 'stop', join(S2, 'run.sh')], { encoding: 'utf8', env: { ...process.env, PIDF: pidf } });
  t('a TERM to run.sh -j stops its running suite before run.sh exits', stop.stdout.trim().split('\n'), ['rc 143', 'suite gone']);
} finally { rmSync(T, { recursive: true, force: true }); }

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
