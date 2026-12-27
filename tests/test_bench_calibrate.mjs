// suite: bench calibration (the versioned task set Opus can pass, and comparisons on it)
// layer: L1
// covers: desk/bin/bench-calibrate.mjs desk/bin/bench.mjs desk/bin/bench-report.mjs
// The bench itself is a stand-in that writes run.json as runBench does; test_bench.mjs runs the real one.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const dir = realpathSync(scratch('bench-calibrate-test-'));
const usage = join(dir, 'usage');
mkdirSync(usage);
process.env.DESK_USAGE_DIR = usage;
const { calibrate, compare, parseArgs } = await import('../desk/bin/bench-calibrate.mjs');
const { loadBenchTasks } = await import('../desk/bin/bench.mjs');
const { runCodex } = await import('../desk/bin/bench-arm3.mjs');

// The file the live gate reads, with a line already in it.
const gateFile = join(usage, 'bench-results.jsonl');
writeFileSync(gateFile, '{"at":"2026-12-01T00:00:00Z","arms":[]}\n');
const gateBefore = readFileSync(gateFile, 'utf8');

const budget = ['--max-budget-usd', '1'];
t('run sets three Opus tries', parseArgs(['run', '--tasks', 's', ...budget]).arms.map((a) => `${a.name}=${a.model}:${a.effort}`).join(' '), 'try-1=opus:medium try-2=opus:medium try-3=opus:medium');
t('compare adds Opus afresh, every arm at one effort', parseArgs(['compare', '--tasks', 's', '--arm', 'sonnet=sonnet', ...budget]).arms.map((a) => `${a.name}=${a.model}:${a.effort}`).join(' '), 'sonnet=sonnet:medium opus=opus:medium');
t('run refuses an --arm', /sets its own arms/.test(throws(() => parseArgs(['run', '--tasks', 's', '--arm', 'a=opus', ...budget]))), true);
t('a Codex model runs through Codex, and a Claude one does not', parseArgs(['compare', '--tasks', 's', '--arm', 'sol=gpt-6.1-sol', ...budget]).arms.map((a) => `${a.name}:${a.runner === runCodex}:${typeof a.refuse}`).join(' '), 'sol:true:function opus:false:undefined');
t('compare needs an --arm', /--arm is required/.test(throws(() => parseArgs(['compare', '--tasks', 's', ...budget]))), true);
t('compare needs each arm\'s model', /name its model/.test(throws(() => parseArgs(['compare', '--tasks', 's', '--arm', 'a', ...budget]))), true);
t('AC5 neither takes an --out', /a folder of its own/.test(throws(() => parseArgs(['run', '--tasks', 's', '--out', 'x', ...budget]))), true);
t('no subcommand is refused', /^usage:/.test(throws(() => parseArgs([]))), true);

// A set of `n` tasks in a folder of its own, each with one hidden test.
function source(name, n) {
  const root = join(dir, name);
  mkdirSync(join(root, 'hidden'), { recursive: true });
  const tasks = Array.from({ length: n }, (_, i) => {
    writeFileSync(join(root, 'hidden', `t${i}.sh`), `check ${i}\n`);
    return { id: `t${i}`, repo: 'acme/widgets', base: 'a'.repeat(40), prompt: `Ticket ${i}`, hidden_tests: { dir: 'hidden', files: [`t${i}.sh`] } };
  });
  const file = join(root, 'tasks.json');
  writeFileSync(file, JSON.stringify({ tasks }));
  return { root, file, calibrated: join(root, 'calibrated') };
}
// The stand-in: `outcome(task, arm)` is each run's status, and every call's options are kept.
const benchCalls = [];
const benchOf = (outcome) => (opts) => {
  benchCalls.push(opts);
  const tasks = loadBenchTasks(opts.tasks).map((x) => ({ task: x.id, runs: opts.arms.map((a) => {
    const status = outcome(x.id, a.name);
    if (status === 'not run') return { arm: a.name, status, why: 'stopped: the cap', dir: null };
    const d = join(opts.out, 'runs', `${x.id}.${a.name}`);
    mkdirSync(d, { recursive: true });
    const why = status === 'failed' ? 'timed out' : null;
    writeFileSync(join(d, 'result.json'), JSON.stringify({ task: x.id, arm: a.name, status, why, model: a.model, ran_at: { model: 'claude-opus-9-9' } }));
    return { arm: a.name, status, why, dir: d };
  }) }));
  writeFileSync(join(opts.out, 'run.json'), JSON.stringify({ seed: '1', tasks, set: opts.set, left_out: opts.leftOut ?? [] }));
  return { report: tasks, quota: { stopped: null } };
};
const calOpts = (s, ...more) => parseArgs(['run', '--tasks', s.file, ...budget, ...more]);
const saved = (s, n) => JSON.parse(readFileSync(join(s.calibrated, `v${n}.json`), 'utf8'));

// AC1, AC2: t0 passes 3, t1 passes 2, t2 passes 1 and fails 1, t3 passes none.
const PASSES = { t0: 3, t1: 2, t2: 1, t3: 0 };
const mixed = (task, arm) => (Number(arm.at(-1)) <= PASSES[task] ? 'accepted' : task === 't2' && arm === 'try-3' ? 'failed' : 'rejected');
const small = source('small', 4);
let c = calibrate(calOpts(small), undefined, { bench: benchOf(mixed) });
t('AC1 the result is saved as version 1', `${c.version} ${basename(c.path)} ${c.saved}`, '1 v1.json true');
t('AC2 a task passed twice or more is kept, and loads as a task set', loadBenchTasks(c.path).map((x) => x.id).join(' '), 't0 t1');
t('AC2 the rest are left out, each with the reason', saved(small, 1).left_out.map((l) => `${l.task}: ${l.why}`).join(' | '),
  't2: Opus passed 1 of 3 tries, and 2 are needed (1 rejected, 1 failed: timed out) | t3: Opus passed 0 of 3 tries, and 2 are needed (3 rejected)');
t('AC1 it records each kept task\'s passes and the model that ran', JSON.stringify([saved(small, 1).calibration.passes, saved(small, 1).calibration.ran_on]), '[{"t0":3,"t1":2},["claude-opus-9-9"]]');
const smallRuns = benchCalls.at(-1).out;
t('AC5 the runs are in a folder of their own, which the set names', `${/^runs-[0-9a-f]{12}-1$/.test(basename(smallRuns))} ${existsSync(join(smallRuns, 'run.json'))} ${saved(small, 1).calibration.runs === basename(smallRuns)}`, 'true true true');
t('no arm may read the task set\'s folder', benchCalls.at(-1).secrets.join(' '), small.root);

// Versions: the same result saves none, a different one the next, and a saved one is never rewritten.
const v1Text = readFileSync(c.path, 'utf8');
c = calibrate(calOpts(small), undefined, { bench: benchOf(mixed) });
t('AC1 the same result again saves no new version', `${c.version} ${c.saved}`, '1 false');
c = calibrate(calOpts(small, '--fresh'), undefined, { bench: benchOf(() => 'accepted') });
t('AC1 a fresh calibration has its own folder and saves the next version', `${c.version} ${benchCalls.at(-1).out === smallRuns.replace(/1$/, '2')} ${c.kept.length}`, '2 true 4');
t('AC1 version 1 is as it was', readFileSync(join(small.calibrated, 'v1.json'), 'utf8') === v1Text, true);

// A calibration stopped part way saves nothing, and the next goes on in the same folder.
const cut = source('cut', 2);
c = calibrate(calOpts(cut), undefined, { bench: benchOf((task, arm) => (task === 't1' && arm === 'try-3' ? 'not run' : 'accepted')) });
t('AC1 a try not run saves no set', `${c.path} ${c.notRun} of ${c.tries} ${readdirSync(cut.calibrated).filter((f) => f.startsWith('v')).length}`, 'null 1 of 6 0');
const cutRuns = benchCalls.at(-1).out;
c = calibrate(calOpts(cut), undefined, { bench: benchOf(() => 'accepted') });
t('and the same command goes on in its folder', `${benchCalls.at(-1).out === cutRuns} v${c.version}`, 'true v1');
appendFileSync(join(cut.root, 'hidden', 't0.sh'), 'changed\n');
calibrate(calOpts(cut), undefined, { bench: benchOf(() => 'accepted') });
t('AC5 a changed hidden test starts a folder of its own, so no try on the old test counts', `${benchCalls.at(-1).out !== cutRuns} ${existsSync(join(cutRuns, 'run.json'))}`, 'true true');

// AC3: fewer than 20 tasks: the report says the bench cannot judge, and no run is paid for.
const cmpOpts = (file, ...more) => parseArgs(['compare', '--tasks', file, '--arm', 'sonnet=sonnet', ...budget, ...more]);
let before = benchCalls.length;
let r = compare(cmpOpts(join(small.calibrated, 'v1.json')), undefined, { bench: benchOf(() => 'accepted') });
t('AC3 the report says the bench cannot judge', r.text.includes('The bench cannot judge: 2 task(s) remain in this set, and a comparison needs at least 20.'), true);
t('AC3 and nothing is run', benchCalls.length, before);
t('AC2 the report lists what calibration left out', r.text.includes('- t3: Opus passed 0 of 3 tries, and 2 are needed (3 rejected)'), true);
const none = source('none', 1);
c = calibrate(calOpts(none), undefined, { bench: benchOf(() => 'rejected') });
t('AC3 a set with no task left cannot judge either', compare(cmpOpts(c.path), undefined, { bench: benchOf(() => 'accepted') }).text.includes('The bench cannot judge: 0 task(s) remain'), true);

// AC4: twenty tasks: Opus and the other model run the one version, in the comparison's own folder.
const big = source('big', 20);
const bigSet = calibrate(calOpts(big), undefined, { bench: benchOf(() => 'accepted') }).path;
before = benchCalls.length;
r = compare(cmpOpts(bigSet), undefined, { bench: benchOf((_, arm) => (arm === 'opus' ? 'accepted' : 'rejected')) });
const ran = benchCalls.at(-1);
t('AC4 both models run on the one version', `${benchCalls.length - before} ${ran.arms.map((a) => a.name).sort().join(',')} ${ran.tasks === bigSet} v${ran.set.version}`, '1 opus,sonnet true v1');
t('AC4 the report names it and puts them side by side', `${r.text.includes(`Calibrated set v1 (${ran.set.digest}), 20 task(s), the same version for every arm.`)} ${r.text.includes('| Tasks accepted, of tasks run | no baseline | 20 of 20 | 0 of 20 |')}`, 'true true');
t('AC3 twenty tasks can judge', r.text.includes('cannot judge'), false);
t('AC5 the comparison is in a folder of its own', `${/^compare-v1-[0-9a-f]{12}-1$/.test(basename(ran.out))} ${existsSync(join(ran.out, 'report.md'))}`, 'true true');
const again = (...arm) => { compare(parseArgs(['compare', '--tasks', bigSet, '--arm', ...arm, ...budget]), undefined, { bench: benchOf(() => 'accepted') }); return benchCalls.at(-1).out === ran.out; };
t('AC5 the same arms go on in it, and the same name on another effort or model has its own', `${again('sonnet=sonnet')} ${again('sonnet=sonnet:high')} ${again('sonnet=haiku')}`, 'true false false');
t('Opus runs afresh: its folder is not the calibration\'s', existsSync(join(ran.out, 'runs', 't0.opus')) && !existsSync(join(ran.out, 'runs', 't0.try-1')), true);
t('no arm may read the calibration\'s runs', ran.secrets.join(' '), big.root);

// AC4: a set that no longer holds what it was saved with is refused before any run.
appendFileSync(join(big.root, 'hidden', 't7.sh'), 'changed\n');
before = benchCalls.length;
t('AC4 a changed hidden test refuses the comparison', /hidden tests of set v1 have changed since it was saved/.test(throws(() => compare(cmpOpts(bigSet), undefined, { bench: benchOf(() => 'accepted') }))) && benchCalls.length === before, true);
t('a set never calibrated is refused', /is not a calibrated set/.test(throws(() => compare(cmpOpts(big.file)))), true);

t('AC5 the file the live gate reads is unchanged byte for byte', readFileSync(gateFile, 'utf8') === gateBefore, true);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench calibration checks passed');
