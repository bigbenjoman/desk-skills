// Calibrates a bench task set, so that it can tell a good model from a weak one, and compares models on
// the result.
//
//   node bench-calibrate.mjs run --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd <usd>]
//                                [--timeout <seconds>] [--seed <n>] [--fresh]
//   node bench-calibrate.mjs compare --tasks <calibrated set> --arm <name>=<model>[:<effort>] [--arm …]
//                                --max-budget-usd <usd> [--total-budget-usd <usd>] [--timeout <seconds>]
//                                [--seed <n>] [--plans <file>] [--providers <file>] [--fresh]
//
// `run` has Opus try every task TRIES times, each try a bench arm of its own, and keeps the tasks it
// passed at least NEEDED times. The kept tasks go to calibrated/v<n>.json beside the task set, a task set
// itself, with the ones left out and why. A version is never rewritten: a calibration that comes out
// different saves the next one. A try that failed (timed out, errored) is not a pass. Where a budget or
// the quota guard stopped it before every try, nothing is saved, and the command without --fresh goes on
// from there.
//
// Before any model runs, each task's merged fix is run against its own hidden tests here, and a task whose
// fix fails is left out, naming the check. With fewer than MIN_TASKS left nothing runs. Before each try it
// asks whether MIN_TASKS tasks can still be kept, counting a try that failed in this invocation as lost,
// and stops once they cannot. spent.jsonl in the calibration's folder holds what each try cost, across
// invocations. A set frozen before its prompts said how the work is tested is refused.
//
// `compare` runs Opus afresh beside the arms given, once per task, all on the one version: calibration's
// own runs chose the tasks, so they would flatter Opus. A set changed since it was saved is refused, and
// one with fewer than MIN_TASKS tasks runs nothing, its report saying the bench cannot judge.
//
// Each calibration (calibrated/runs-<digest>-<n>/, the digest of its tasks and their hidden tests) and
// comparison (calibrated/compare-v<version>-<digest>-<n>/, the digest of its arms) has a folder of its own.
// The same command goes on in the newest, reusing its scored runs; --fresh starts another. Neither writes
// to the results file the levers gate reads (bench-report.mjs writeReport).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
import { isMain } from './is-main.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { loadBenchTasks, parseArgs as benchArgs, promptFor, readRepo, runBench, testCommands } from './bench.mjs';
import { mergedFixFails } from './bench-build.mjs';
import { CODEX_SIDE } from './bench-arm3.mjs';
import { armVendor } from './bench-quota.mjs';
import { MIN_TASKS, calibrationOf, writeReport } from './bench-report.mjs';

const USAGE = `usage: bench-calibrate.mjs run --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd <usd>] [--timeout <seconds>] [--seed <n>] [--fresh]
       bench-calibrate.mjs compare --tasks <calibrated set> --arm <name>=<model>[:<effort>] [--arm …] --max-budget-usd <usd> [--total-budget-usd <usd>] [--timeout <seconds>] [--seed <n>] [--plans <file>] [--providers <file>] [--fresh]`;
export const TRIES = 3;
export const NEEDED = 2;
export const OPUS = 'opus';
// Calibration and every compared arm that names no effort of its own.
export const EFFORT = 'medium';
const TRY_ARMS = Array.from({ length: TRIES }, (_, i) => `try-${i + 1}=${OPUS}:${EFFORT}`);

// argv -> bench.mjs's options with this command's arms, plus { cmd, fresh }.
export function parseArgs([cmd, ...argv]) {
  if (!Object.hasOwn(SUBCOMMANDS, cmd ?? '')) throw new Error(USAGE);
  if (argv.includes('--out')) throw new Error('--out is not taken: each calibration and comparison has a folder of its own beside its task set');
  const rest = argv.filter((a) => a !== '--fresh');
  const own = { cmd, fresh: rest.length < argv.length };
  if (cmd === 'run') {
    if (rest.includes('--arm')) throw new Error(`run sets its own arms: ${TRIES} tries on ${OPUS} at ${EFFORT}`);
    return { ...benchArgs([...rest, ...TRY_ARMS.flatMap((a) => ['--arm', a])]), ...own };
  }
  if (!rest.includes('--arm')) throw new Error(`refusing to start: --arm is required, the model to compare with ${OPUS}\n${USAGE}`);
  const o = benchArgs([...rest, '--arm', `${OPUS}=${OPUS}:${EFFORT}`]);
  const bare = o.arms.find((a) => !a.model);
  if (bare) throw new Error(`--arm ${bare.name}: name its model, as <name>=<model>[:<effort>]`);
  return { ...o, arms: o.arms.map((a) => ({ ...a, effort: a.effort ?? EFFORT, ...(armVendor(a) === 'codex' ? CODEX_SIDE : {}) })), ...own };
}

// The newest numbered folder or file `<prefix><n><suffix>` in `dir`. -> n, 0 where there is none
function newest(dir, prefix, suffix = '') {
  const names = existsSync(dir) ? readdirSync(dir) : [];
  return Math.max(0, ...names.filter((f) => f.startsWith(prefix) && f.endsWith(suffix))
    .map((f) => f.slice(prefix.length, f.length - suffix.length)).filter((n) => /^\d+$/.test(n)).map(Number));
}
const runFolder = (dir, prefix, fresh) => join(dir, `${prefix}${Math.max(1, newest(dir, prefix) + (fresh ? 1 : 0))}`);

// What a version holds, hidden tests included: `tasks` as loadBenchTasks gives them.
export function setDigest(tasks) {
  const h = createHash('sha256');
  for (const t of tasks) {
    const { dir, files, run = null } = t.hidden_tests;
    h.update(JSON.stringify([t.id, t.repo, t.base, promptFor(t, {}), files, run]));
    for (const f of files) h.update(createHash('sha256').update(readFileSync(join(dir, f))).digest());
  }
  return h.digest('hex').slice(0, 12);
}

// One task's tries -> { passes, notRun, why }: why it is left out, null where it is kept.
export function judgeTask(runs) {
  const of = (status) => runs.filter((r) => r.status === status);
  const passes = of('accepted').length;
  const failed = of('failed');
  const rest = [of('rejected').length && `${of('rejected').length} rejected`,
    failed.length && `${failed.length} failed: ${[...new Set(failed.map((r) => r.why ?? 'no reason recorded'))].join('; ')}`].filter(Boolean);
  return { passes, notRun: of('not run').length,
    why: passes >= NEEDED ? null : `Opus passed ${passes} of ${TRIES} tries, and ${NEEDED} are needed (${rest.join(', ')})` };
}

// The models the runs' own logs name.
const ranOn = (report) => [...new Set(report.flatMap((t) => t.runs).map((r) => r.dir && join(r.dir, 'result.json'))
  .filter((f) => f && existsSync(f)).map((f) => JSON.parse(readFileSync(f, 'utf8')).ran_at?.model).filter(Boolean))].sort();

// Why a task may not be calibrated on, from its merged fix on this computer: (task, folder for the test
// output) -> why, or null. Each repo's config is read once.
function mergedFixCheck() {
  const repos = new Map();
  return (task, dir) => {
    if (!repos.has(task.repo)) repos.set(task.repo, readRepo(task.repo));
    const repo = repos.get(task.repo);
    if (JSON.stringify(testCommands(repo)) !== JSON.stringify(task.test_commands)) return `its prompt gives other test commands than ${task.repo}'s §4 Unit tests now: freeze it again with bench-build.mjs --rewrite`;
    return mergedFixFails(repo, task, dir);
  };
}

// The count of a calibration's tries as they come in, for runBench's `watch`: which tasks are kept, which
// can no longer be, and what each try cost, appended to `file`.
function tryCount(tasks, min, budget, file) {
  const tries = new Map(tasks.map((t) => [t.id, { passed: 0, missed: 0 }]));
  const count = (test) => [...tries.values()].filter(test).length;
  const kept = () => count((t) => t.passed >= NEEDED);
  const lost = () => count((t) => t.missed > TRIES - NEEDED);
  let halted = false;
  return {
    settled(task, arm, status, result = null) {
      tries.get(task)[status === 'accepted' ? 'passed' : 'missed'] += 1;
      if (result) appendFileSync(file, `${JSON.stringify({ task, arm, status, usd: result.cost ?? budget })}\n`);
    },
    due() {
      halted = tasks.length - lost() < min;
      return halted ? `${min} tasks can no longer be kept` : null;
    },
    end: () => (halted ? { kept: kept(), lost: lost(), spent: jsonlRows(file).reduce((s, r) => s + r.usd, 0) } : null),
  };
}

// -> { path, version, kept, leftOut, saved } | { path: null, leftOut, … } with one of
//   short: { passing, of, more }     too few tasks whose merged fix passes, so nothing ran
//   halted: { kept, lost, spent }    too few tasks can still be kept
//   notRun, tries, stopped           a budget or the quota guard stopped it
//   saved: false where the newest version already holds this very result.
export function calibrate(opts, log = () => {}, { bench = runBench, check = mergedFixCheck(), min = MIN_TASKS } = {}) {
  const source = resolve(opts.tasks);
  const dir = join(dirname(source), 'calibrated');
  const tasks = loadBenchTasks(source);
  const old = tasks.filter((t) => !t.merge || !t.compared || !t.test_commands);
  if (old.length) {
    throw new Error(`refusing to start: ${old.length} task(s) were frozen before a prompt said how the work is tested, so a good model would fail them. Freeze them again:\n`
      + `node bench-build.mjs --set ${source} --rewrite ${old.map((t) => `--pr ${t.repo}#${t.pr ?? '<n>'}`).join(' ')}`);
  }
  const out = runFolder(dir, `runs-${setDigest(tasks)}-`, opts.fresh);
  mkdirSync(out, { recursive: true });
  const broken = new Map();
  for (const t of tasks) {
    log(`checking ${t.id} against its merged fix`);
    const why = check(t, join(out, 'merged', t.id));
    if (why) { broken.set(t.id, why); log(`  left out: ${why}`); }
  }
  const passing = tasks.filter((t) => !broken.has(t.id));
  const leftOutOf = (whys) => tasks.filter((t) => whys.get(t.id)).map((t) => ({ task: t.id, why: whys.get(t.id) }));
  if (passing.length < min) return { path: null, leftOut: leftOutOf(broken), short: { passing: passing.length, of: tasks.length, more: min - passing.length } };
  const watch = tryCount(passing, min, Number(opts.budget), join(out, 'spent.jsonl'));
  const { report, quota } = bench({ ...opts, out, taskList: passing, watch, set: { calibration: true }, secrets: [dirname(source)] }, log);
  const judged = new Map(report.map((t) => [t.task, judgeTask(t.runs)]));
  const whys = new Map([...broken, ...[...judged].map(([id, j]) => [id, j.why])]);
  const notRun = [...judged.values()].reduce((s, j) => s + j.notRun, 0);
  const halted = watch.end();
  if (halted) return { path: null, leftOut: leftOutOf(broken), halted };
  if (notRun) return { path: null, leftOut: leftOutOf(broken), notRun, tries: passing.length * TRIES, stopped: quota?.stopped ?? null };
  const kept = passing.filter((t) => !judged.get(t.id).why);
  const leftOut = leftOutOf(whys);
  const body = {
    calibration: { digest: setDigest(kept), source: relative(dir, source), runs: relative(dir, out), model: OPUS, effort: EFFORT, ran_on: ranOn(report),
      tries: TRIES, needed: NEEDED, passes: Object.fromEntries(kept.map((t) => [t.id, judged.get(t.id).passes])) },
    tasks: kept.map((t) => ({ ...t, hidden_tests: { ...t.hidden_tests, dir: relative(dir, t.hidden_tests.dir) } })),
    left_out: leftOut,
  };
  const last = newest(dir, 'v', '.json');
  const fileOf = (n) => join(dir, `v${n}.json`);
  if (last) {
    const { calibration: { version, saved_at, ...calibration }, ...rest } = JSON.parse(readFileSync(fileOf(last), 'utf8'));
    if (JSON.stringify({ calibration, ...rest }) === JSON.stringify(body)) return { path: fileOf(last), version, kept, leftOut, saved: false };
  }
  const version = last + 1;
  mkdirSync(dir, { recursive: true });
  writeFileSync(fileOf(version), `${JSON.stringify({ ...body, calibration: { version, saved_at: new Date().toISOString(), ...body.calibration } }, null, 2)}\n`, { flag: 'wx' });
  return { path: fileOf(version), version, kept, leftOut, saved: true };
}

// Runs the arms on one calibrated set and writes the comparison's report. -> writeReport's result
export function compare(opts, log = () => {}, { bench = runBench } = {}) {
  const file = resolve(opts.tasks);
  const set = calibrationOf(file);
  if (!set) throw new Error(`refusing to start: ${file} is not a calibrated set. Make one with bench-calibrate.mjs run`);
  const { left_out: leftOut = [], tasks: listed, calibration: { source } } = JSON.parse(readFileSync(file, 'utf8'));
  const names = opts.arms.map((a) => a.name);
  const arms = createHash('sha256').update(JSON.stringify(opts.arms.map((a) => [a.name, a.model, a.effort]).sort())).digest('hex').slice(0, 12);
  const out = runFolder(dirname(file), `compare-v${set.version}-${arms}-`, opts.fresh);
  if (set.tasks < MIN_TASKS) {
    const why = `set v${set.version} has too few tasks to judge a model by`;
    log(`nothing run: ${why}`);
    mkdirSync(out, { recursive: true });
    const tasks = listed.map((t) => ({ task: t.id, order: names, runs: names.map((arm) => ({ arm, status: 'not run', why, dir: null })) }));
    writeFileSync(join(out, 'run.json'), `${JSON.stringify({ seed: opts.seed, spent: 0, tasks, left_out: leftOut, set }, null, 2)}\n`);
  } else {
    if (setDigest(loadBenchTasks(file)) !== set.digest) throw new Error(`refusing to start: the tasks or hidden tests of set v${set.version} have changed since it was saved. Calibrate again with bench-calibrate.mjs run`);
    bench({ ...opts, out, set, leftOut, secrets: [dirname(resolve(dirname(file), source))] }, log);
  }
  return writeReport({ tasks: file, out, blind: join(out, 'blind'), baseline: join(out, 'phase0-baseline.txt'), plans: resolve(opts.plans ?? join(out, 'plans.json')) });
}

const toStderr = (m) => console.error(m);
// What each subcommand runs, given parseArgs' options.
export const SUBCOMMANDS = {
  run(o) {
    const r = calibrate(o, toStderr);
    if (r.short || r.halted) {
      const { short, halted } = r;
      console.log(short
        ? `Nothing run: ${short.passing} of ${short.of} task(s) have a merged fix that passes its own hidden tests here, and ${MIN_TASKS} are needed: ${short.more} more. Add them with bench-build.mjs --target.`
        : `Stopped, no set saved: ${MIN_TASKS} tasks can no longer be kept. ${halted.kept} kept, ${halted.lost} lost, $${halted.spent.toFixed(2)} spent on this calibration.`);
      for (const l of r.leftOut) console.log(`  left out ${l.task}: ${l.why}`);
      process.exitCode = 1;
      return;
    }
    if (!r.path) {
      console.log(`No set saved: ${r.notRun} of ${r.tries} tries have not run${r.stopped ? ` (${r.stopped})` : ''}. Run the command again without --fresh to go on from there: a scored try is not run twice.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Set v${r.version}: ${r.kept.length} task(s) kept, ${r.leftOut.length} left out${r.saved ? '' : ' (unchanged, no new version)'}`);
    for (const l of r.leftOut) console.log(`  left out ${l.task}: ${l.why}`);
    if (r.kept.length < MIN_TASKS) console.log(`The bench cannot judge on this set: a comparison needs at least ${MIN_TASKS} tasks.`);
    console.log(`set: ${r.path}`);
  },
  compare(o) {
    const { path, text } = compare(o, toStderr);
    process.stdout.write(text);
    console.log(`report: ${path}`);
  },
};

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const o = parseArgs(process.argv.slice(2));
    SUBCOMMANDS[o.cmd](o);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
