// The test-output arms: frozen tasks run on one model and effort three times, as the baseline, with test
// and build output shortened by `compact`, and with it shortened by `rtk` (test-output.mjs has both), so
// what those commands show the model is the difference between the sides.
//
//   node bench-test-output.mjs --tasks <file.json> --max-budget-usd <usd> [--total-budget-usd <usd>]
//                              [--out <dir>] [--timeout <seconds>] [--seed <n>] [--limit 12]
//                              [--baseline-arm opus] [--model opus]
//   node bench-test-output.mjs report --tasks <file.json> [--out <dir>] [--baseline-arm opus]
//
// It runs under the bench's own caps: the per-run and total budgets, and the weekly quota guard's cap and
// reserve. The baseline arm keeps the name and model an earlier run gave it, as in bench-arm-pack.mjs, so
// its stored results are reused. A treated arm's checkout gets a PreToolUse hook in that run's settings
// file alone; its system text says what the output looks like and names the filter's build, so a changed
// filter is a new run. rtk is used only where it is already on PATH, and never installed. Its arm is
// stopped before any run, with the reason, where it is missing or has no filter for any test or build
// command the tasks' repos configure.
//
// The tasks are whole implementation tasks, not Stage 4b sessions, so this measures the treatments over a
// ticket's whole work; test-output-replay.mjs is what reads Stage 4b logs. Each run keeps the raw logs and
// the treatment's own record as test-logs/. A failed run is made again by the next invocation, so it is
// first copied to <out>/test-output-attempts.json, and its cost and quota still count.
//
// The report is printed, not saved. It holds each treatment to BAR and reads met, not met or insufficient
// evidence. It changes no setting.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baselineArgs, cmdItems, loadBenchTasks, parseArgs as benchArgs, printBench, readRepo, runBench, runClaude, runKey, shq } from './bench.mjs';
import { SCORED, allInput, loadRun } from './bench-report.mjs';
import { outcomes, WRITE_TOOLS } from './log-tool-calls.mjs';
import { quantile } from './quantile.mjs';
import { pick } from './subcommands.mjs';
import { COMPACT, REFUSED, RTK, RUNS_FILE, SHIM, classify, findRtk, testPart, unwrapped } from './test-output.mjs';
import { logUsage } from './worker-cost.mjs';

const EFFORT = 'medium';
const HERE = dirname(realpathSync(fileURLToPath(import.meta.url)));
const FILTER = join(HERE, 'test-output.mjs');
// The files that decide which commands are treated and what is shown of them.
const FILTER_SOURCES = ['test-output.mjs', 'shell-parts.mjs', 'bench-checks.mjs', 'cut-text.mjs'];
const LOGS = 'test-logs';
const ATTEMPTS = 'test-output-attempts.json';
// The bar a treatment is shown against: the share less median input, over at least this many tasks scored on both sides, with no diagnostic line lost and no task fewer accepted.
export const BAR = Object.freeze({ less: 0.2, pairs: 12 });

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const total = (list) => list.reduce((s, x) => s + x, 0);
const readLines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }) : []);

// ---- the arms ------------------------------------------------------------------------------------
// What a treated arm is told. `build` names the filter that made the output: the hash of FILTER_SOURCES,
// and for rtk its version.
export const systemText = (treatment, build) => `Test and build commands you run in this session are run once, with their whole output saved to a log file, and you are shown a shortened result: lines about passing tests are left out, and the log's path and the exit status are given. If you need more than you are shown, read the log at that path rather than running the command again. This applies only to a test or build command run by itself, one per call, with no pipe or redirect.

(filter: ${treatment}, ${build})`;

// A treated arm's runner: the run's own settings file gets the hook, and leave to read the logs.
function runTreatedArm(task, arm, wt, settings, opts, dir) {
  const parent = dirname(settings);
  const logDir = join(parent, LOGS), shim = join(parent, SHIM), config = join(parent, 'test-output.json');
  mkdirSync(logDir);
  const s = JSON.parse(readFileSync(settings, 'utf8'));
  writeFileSync(config, JSON.stringify({ treatment: arm.treatment, logDir, shim, allow: s.permissions.allow, deny: s.permissions.deny }));
  // The command the model's is turned into names only this run's folder: an arm's settings deny any
  // command naming the primary checkout, which may be where this script is.
  writeFileSync(shim, `#!/bin/sh\nexec ${shq(process.execPath)} ${shq(FILTER)} run ${shq(config)} "$1"\n`);
  chmodSync(shim, 0o755);
  s.permissions.allow = [...s.permissions.allow, `Read(/${logDir}/**)`, `Bash(${shq(shim)} *)`];
  s.permissions.additionalDirectories = [...(s.permissions.additionalDirectories ?? []), logDir];
  const hook = { matcher: 'Bash', hooks: [{ type: 'command', command: `${shq(process.execPath)} ${shq(FILTER)} hook ${shq(config)}`, timeout: 30 }] };
  s.hooks = { ...s.hooks, PreToolUse: [...(s.hooks?.PreToolUse ?? []), hook] };
  writeFileSync(settings, `${JSON.stringify(s, null, 2)}\n`);
  try { return runClaude(task, arm, wt, settings, opts, dir); } finally {
    rmSync(join(dir, LOGS), { recursive: true, force: true });
    cpSync(logDir, join(dir, LOGS), { recursive: true });
  }
}

// Why the rtk arm cannot run on these repos, or null: rtk is missing, or it has no filter for any test or
// build command they configure.
const ROWS = ['test-cmd', 'related-test-cmd', 'typecheck-cmd', 'lint-cmd', 'build-cmd'];
export function rtkWhy(rtk, commands) {
  if (rtk.why) return `unavailable: ${rtk.why}`;
  return commands.some((c) => testPart(c)?.rtk) ? null : `unsupported commands: rtk ${rtk.version} has no filter for ${commands.join(', ')}`;
}
const repoCommands = (tasks) => [...new Set([...new Set(tasks.map((t) => t.repo))].flatMap((name) => {
  const repo = readRepo(name);
  return ROWS.flatMap((id) => { try { return cmdItems(repo, id).map((i) => i.cmd); } catch { return []; } });
}))];

// argv -> bench.mjs's options with the baseline arm, plus { limit, report }. An --arm of its own is refused.
export function parseArgs(argv) {
  const { name, rest: args } = pick(SUBCOMMANDS, argv);
  const report = name === 'report';
  const o = baselineArgs(args, { script: 'bench-test-output.mjs', sides: `${COMPACT} and ${RTK}`, limit: BAR.pairs, effort: EFFORT, reserved: [COMPACT, RTK] });
  // A report spends nothing, so it needs no budget.
  const b = benchArgs([...o.rest, ...(report ? ['--max-budget-usd', '1'] : []), '--arm', o.arm]);
  return { ...b, out: resolve(b.out || join(dirname(resolve(b.tasks)), 'bench-out')), baseline: o.baseline, limit: o.limit, report };
}

// The three arms: the baseline, then each treatment on the same model and effort.
export function testOutputArms([base], rtk, commands) {
  const build = createHash('sha256').update(FILTER_SOURCES.map((f) => readFileSync(join(HERE, f), 'utf8')).join('\0')).digest('hex').slice(0, 12);
  const treated = (treatment, b) => ({ ...base, name: treatment, treatment, system: systemText(treatment, b), runner: runTreatedArm });
  const why = rtkWhy(rtk, commands);
  return [base, treated(COMPACT, `build ${build}`),
    { ...treated(RTK, `rtk ${rtk.version ?? 'none'}, build ${build}`), refuse: () => why }];
}

// What the hook and the wrapper recorded in a run's folder, and what the bar reads of it:
// { treated, failing, lost, unchecked }, the last the failing commands whose lost lines cannot be counted.
const recordsIn = (dir) => readLines(join(dir, LOGS, RUNS_FILE));
function barCounts(records) {
  const treated = records.filter((x) => 'exit' in x);
  const failing = treated.filter((x) => x.exit !== 0);
  return { treated: treated.length, failing: failing.length, lost: total(failing.map((x) => x.lost)), unchecked: failing.filter((x) => !x.checked).length };
}

// Copies each failed result these arms would run again over to <out>/test-output-attempts.json, once:
// { current: [this invocation's run folders], attempts: [{ run, arm, at, why, cost, points, counts }] }. The
// report counts the attempts of `current` runs, so an earlier build of a filter is not this one's.
export function keepFailed(out, tasks, arms) {
  const file = join(out, ATTEMPTS);
  const attempts = readJson(file)?.attempts ?? [];
  const current = [];
  for (const task of tasks) for (const arm of arms) {
    const run = `${task.id}.${arm.name}.${runKey(task, arm)}`;
    current.push(run);
    const r = readJson(join(out, 'runs', run, 'result.json'));
    if (r?.status !== 'failed' || attempts.some((a) => a.run === run && a.at === r.at)) continue;
    attempts.push({ run, arm: arm.name, at: r.at, why: r.why, cost: r.cost ?? null, points: r.quota?.points ?? null, counts: barCounts(recordsIn(join(out, 'runs', run))) });
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ current, attempts }, null, 2)}\n`);
}

export function runTestOutputArms(opts, log = () => {}, { rtk = findRtk() } = {}) {
  const tasks = loadBenchTasks(opts.tasks).slice(0, opts.limit); // cut-ok: a list
  const arms = testOutputArms(opts.arms, rtk, repoCommands(tasks));
  log(`rtk: ${rtk.version ?? rtk.why}`);
  keepFailed(opts.out, tasks, arms);
  return runBench({ ...opts, arms, taskList: tasks }, log);
}

// ---- the report ----------------------------------------------------------------------------------
// One session's test and build commands, from its transcript, each call with a result that was not
// refused. -> { runs, reruns, logReads }
//   reruns: a command run again with no file written through a tool since it last ran, which is what a
//     model does when it was not shown enough; logReads: calls that read a treated run's full log.
export function transcriptUse(text) {
  const u = { runs: 0, reruns: 0, logReads: 0 };
  const last = new Map();
  let writes = 0;
  for (const { tool, input, error, denied, body } of outcomes(text)) {
    if (denied || REFUSED.test(body)) continue;
    if (WRITE_TOOLS.includes(tool)) { if (!error) writes += 1; continue; }
    // The transcript may name the command as the model wrote it or as the hook rewrote it.
    const command = unwrapped(String(input?.command ?? ''));
    if ([command, String(input?.file_path ?? ''), String(input?.path ?? '')].some((s) => s.includes(`/${LOGS}/`))) { if (!error) u.logReads += 1; continue; }
    if (tool !== 'Bash' || !classify(command)) continue;
    u.runs += 1;
    if (last.get(command) === writes) u.reruns += 1;
    last.set(command, writes);
  }
  return u;
}

// The model and effort a run was made at. The model is the one its session's log names, never the one
// asked for: an alias such as `opus` may have meant another model when a stored run was made. The effort
// is no alias, so what was asked for stands where the log names none. -> text, null with no model named
const madeAt = (r) => (r?.ran_at?.model ? `${r.ran_at.model} at ${r.ran_at.effort ?? r.effort}` : null);
// A sum over attempts, some with no figure. -> { sum, missing, of }
const summed = (list) => { const got = list.filter((v) => typeof v === 'number'); return { sum: total(got), missing: list.length - got.length, of: list.length }; };
const tally = (list) => { const m = new Map(); for (const x of list) m.set(x, (m.get(x) ?? 0) + 1); return m; };

// Each arm of the run in <out>, with everything the report says of it.
export function armRows(out) {
  const raw = readJson(join(out, 'run.json'));
  if (!raw) throw new Error(`cannot read the bench run ${join(out, 'run.json')}`);
  const run = loadRun(out);
  const dirs = new Map((raw.tasks ?? []).flatMap((t) => t.runs.map((r) => [`${t.task} ${r.arm}`, r.dir])));
  const { current = [], attempts = [] } = readJson(join(out, ATTEMPTS)) ?? {};
  const arms = new Map(run.arms.map((arm) => {
    const runs = run.tasks.flatMap((t) => t.runs.filter((r) => r.arm === arm).map((r) => ({ task: t.task, ...r, dir: dirs.get(`${t.task} ${arm}`) }))).filter((r) => r.status !== 'not run');
    const before = attempts.filter((a) => a.arm === arm && current.includes(a.run) && !runs.some((r) => basename(r.dir) === a.run && r.result?.at === a.at));
    const records = runs.flatMap((r) => recordsIn(r.dir));
    const counts = [barCounts(records), ...before.map((a) => a.counts)];
    const use = runs.map((r) => {
      const f = join(r.dir, 'transcript.jsonl');
      const text = existsSync(f) ? readFileSync(f, 'utf8') : '';
      return { status: r.status, ms: logUsage(text)?.ms, ...transcriptUse(text) };
    });
    const is = (s) => runs.filter((r) => r.status === s).length;
    return [arm, {
      arm, status: new Map(runs.map((r) => [r.task, r.status])),
      input: new Map(runs.filter((r) => SCORED.has(r.status) && r.result?.tokens).map((r) => [r.task, allInput(r.result.tokens)])),
      accepted: is('accepted'), rejected: is('rejected'), failed: is('failed') + before.length,
      madeAt: new Map(runs.map((r) => [r.task, madeAt(r.result)])),
      cost: summed([...runs.map((r) => r.result?.cost), ...before.map((a) => a.cost)]),
      points: summed([...runs.map((r) => r.result?.quota?.points), ...before.map((a) => a.points)]),
      minutes: quantile(use.filter((r) => SCORED.has(r.status)).map((r) => r.ms).filter(Boolean).map((v) => v / 60000), 0.5),
      commands: total(use.map((r) => r.runs)), reruns: total(use.map((r) => r.reruns)), logReads: total(use.map((r) => r.logReads)),
      ...Object.fromEntries(Object.keys(counts[0]).map((k) => [k, total(counts.map((c) => c[k]))])),
      fallbacks: tally(records.map((x) => x.fallback).filter(Boolean)), leftAlone: tally(records.map((x) => x.left_alone).filter(Boolean)),
    }];
  }));
  return { arms, stops: new Map(run.armStops.map((s) => [s.arm, s.why])) };
}

// One treatment against the bar. -> { verdict, why: [each part, as a phrase] }
export function judge(base, arm) {
  const pairs = [...arm.input.keys()].filter((t) => base.input.has(t));
  const mid = (a) => quantile(pairs.map((t) => a.input.get(t)), 0.5);
  const was = mid(base), now = mid(arm);
  const less = was ? 1 - now / was : null;
  // A failed run is not an accepted one, so a treatment that breaks runs cannot pass on the rest.
  const both = [...arm.status.keys()].filter((t) => base.status.has(t));
  const accepted = (a) => both.filter((t) => a.status.get(t) === 'accepted').length;
  const why = [less == null ? 'no input tokens to compare' : `${(100 * less).toFixed(1)}% less median input over ${pairs.length} pair(s) (bar ${100 * BAR.less}% over ${BAR.pairs})`,
    `${arm.lost} diagnostic line(s) lost over ${arm.failing} failing command(s) treated`, `${accepted(arm)} accepted against ${accepted(base)} on the same ${both.length} task(s)`];
  const apart = pairs.filter((t) => !base.madeAt.get(t) || base.madeAt.get(t) !== arm.madeAt.get(t));
  if (apart.length) why.push(`${apart.length} pair(s) not known to have run on one model and effort`);
  if (arm.unchecked) why.push(`${arm.unchecked} failing command(s) whose lost lines cannot be counted`);
  // With nothing treated, or no failing command among it, the run says nothing of what a filter loses.
  if (pairs.length < BAR.pairs || apart.length || !arm.treated) return { verdict: 'insufficient evidence', why };
  if (!(now / was <= 1 - BAR.less) || arm.lost > 0 || accepted(arm) < accepted(base)) return { verdict: 'not met', why };
  return { verdict: arm.failing && !arm.unchecked ? 'met' : 'insufficient evidence', why };
}

const cell = (s) => String(s).replace(/\|/g, '\\|');
const list = (m) => ([...m].sort((a, b) => b[1] - a[1]).map(([why, n]) => `${why} (${n})`).join('; ') || 'none');
// A total per accepted task, saying how many attempts have no figure rather than counting them as zero.
const perAccepted = (x, accepted, show, what) => {
  if (!accepted) return 'no task accepted';
  if (x.missing === x.of) return `missing: no attempt recorded its ${what}`;
  return `${x.missing ? 'at least ' : ''}${show(x.sum / accepted)}${x.missing ? ` (${what} missing for ${x.missing} of ${x.of} attempt(s))` : ''}`;
};
const ROW = [
  ['Model and effort run', (a) => [...new Set([...a.madeAt.values()].map((v) => v ?? 'not named in the log'))].join(', ')],
  ['Tasks accepted, of tasks scored', (a) => `${a.accepted} of ${a.accepted + a.rejected}`],
  ['Failed attempts, earlier ones included', (a) => a.failed],
  ['Claude quota points per accepted task', (a) => perAccepted(a.points, a.accepted, (n) => n.toFixed(2), 'quota reading')],
  ['API-equivalent cost per accepted task', (a) => perAccepted(a.cost, a.accepted, (n) => `$${n.toFixed(2)}`, 'cost')],
  ['Median input tokens per scored run', (a) => (a.input.size ? Math.round(quantile([...a.input.values()], 0.5)).toLocaleString('en-US') : 'missing')],
  ['Median elapsed minutes per scored run', (a) => (a.minutes == null ? 'missing' : a.minutes.toFixed(1))],
  ['Test and build commands run', (a) => a.commands],
  ['Retries: run again with no edit since', (a) => a.reruns],
  ['Fallback reads of the full log', (a, base) => (base ? '—' : a.logReads)],
  ['Commands treated', (a, base) => (base ? '—' : a.treated)],
  ['Shown unchanged (fallbacks)', (a, base) => (base ? '—' : list(a.fallbacks))],
  ['Unsupported, left alone', (a, base) => (base ? '—' : list(a.leftAlone))],
];

export function renderComparison({ arms, stops }, { out, baseline }) {
  const base = arms.get(baseline);
  if (!base) throw new Error(`the run in ${out} has no arm named ${baseline}: name its baseline with --baseline-arm`);
  const treated = [COMPACT, RTK].filter((n) => arms.has(n));
  if (!treated.length) throw new Error(`the run in ${out} has neither ${COMPACT} nor ${RTK}: another bench run may have replaced its run.json`);
  const ran = [base, ...treated.filter((n) => arms.get(n).status.size).map((n) => arms.get(n))];
  const lines = [`TEST-OUTPUT TREATMENTS — ${out}`, '', `| Figure | ${ran.map((a) => a.arm).join(' | ')} |`, `|---|${ran.map(() => '---|').join('')}`];
  for (const [label, f] of ROW) lines.push(`| ${label} | ${ran.map((a) => cell(f(a, a === base))).join(' | ')} |`);
  lines.push('');
  for (const n of treated) {
    if (stops.has(n)) lines.push(`${n}: stopped: ${stops.get(n)}`);
    const j = judge(base, arms.get(n));
    lines.push(`${n}: ${j.verdict}: ${j.why.join(' · ')}`);
  }
  lines.push('', 'These are whole implementation tasks, not Stage 4b sessions: test-output-replay.mjs reads those. Cost and quota count every attempt, accepted or not. Elapsed time includes waiting for the test lock. Nothing is adopted from this report.');
  return lines.join('\n');
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

const printComparison = (o) => console.log(renderComparison(armRows(o.out), o));
// What each subcommand runs, given parseArgs' options; '' with none named.
export const SUBCOMMANDS = {
  ''(o) { printBench(runTestOutputArms(o, (m) => console.error(m))); printComparison(o); },
  report: printComparison,
};

if (isMain) {
  try {
    const o = parseArgs(process.argv.slice(2));
    SUBCOMMANDS[o.report ? 'report' : ''](o);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
