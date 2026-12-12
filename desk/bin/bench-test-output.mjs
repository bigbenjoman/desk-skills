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
import { cmdItems, loadBenchTasks, parseArgs as benchArgs, printBench, readRepo, runBench, runClaude, runKey, shq } from './bench.mjs';
import { SCORED, allInput, loadRun } from './bench-report.mjs';
import { resultsIn, WRITE_TOOLS } from './log-tool-calls.mjs';
import { quantile } from './quantile.mjs';
import { COMPACT, RTK, RUNS_FILE, SHIM, classify, findRtk, testPart, unwrapped } from './test-output.mjs';

const MODEL = 'opus';
const EFFORT = 'medium';
const HERE = dirname(realpathSync(fileURLToPath(import.meta.url)));
const FILTER = join(HERE, 'test-output.mjs');
const LOGS = 'test-logs';
const ATTEMPTS = 'test-output-attempts.json';
// The bar a treatment is shown against: the share less median input, over at least this many tasks scored on both sides, with no failure line lost and no task fewer accepted.
export const BAR = Object.freeze({ less: 0.2, pairs: 12 });

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const readLines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }) : []);

// ---- the arms ------------------------------------------------------------------------------------
// What a treated arm is told. `build` names the filter that made the output: this file's hash, and for
// rtk its version.
export const systemText = (treatment, build) => `Test and build commands you run in this session are run once, with their whole output saved to a log file, and you are shown a shortened result: lines about passing tests are left out, and the log's path and the exit status are given. If you need more than you are shown, read the log at that path rather than running the command again. This applies only to a test or build command run by itself, one per call, with no pipe or redirect.

(filter: ${treatment}, ${build})`;

// The baseline's runner: claude as the bench runs it, timed.
export function runTimed(...args) {
  const began = Date.now();
  const r = runClaude(...args);
  return { ...r, extra: { elapsed_ms: Date.now() - began } };
}

// A treated arm's runner: the run's own settings file gets the hook, and leave to read the logs.
export function runTreatedArm(task, arm, wt, settings, opts, dir, over) {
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
  try { return runTimed(task, arm, wt, settings, opts, dir, over); } finally {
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
  const report = argv[0] === 'report';
  const args = report ? argv.slice(1) : argv;
  if (args.includes('--arm')) throw new Error(`bench-test-output.mjs sets its own arms: the baseline, ${COMPACT} and ${RTK}, all on --model at ${EFFORT}`);
  const own = { '--limit': 'limit', '--baseline-arm': 'baseline', '--model': 'model' };
  const o = { limit: String(BAR.pairs), baseline: 'opus', model: MODEL };
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (!own[args[i]]) { rest.push(args[i]); continue; }
    if (i + 1 >= args.length) throw new Error(`${args[i]} needs a value`);
    o[own[args[i]]] = args[++i];
  }
  if (!/^\d+$/.test(o.limit) || !(Number(o.limit) > 0)) throw new Error(`--limit must be a positive whole number, not ${o.limit}`);
  if ([COMPACT, RTK].includes(o.baseline)) throw new Error(`--baseline-arm cannot be ${o.baseline}, a treatment's own name`);
  if (!/^[\w.-]+$/.test(o.model)) throw new Error(`--model must be a model name, not ${o.model}`);
  // A report spends nothing, so it needs no budget.
  const b = benchArgs([...rest, ...(report ? ['--max-budget-usd', '1'] : []), '--arm', `${o.baseline}=${o.model}:${EFFORT}`]);
  return { ...b, out: resolve(b.out || join(dirname(resolve(b.tasks)), 'bench-out')), baseline: o.baseline, limit: Number(o.limit), report };
}

// The three arms: the baseline, then each treatment on the same model and effort.
export function testOutputArms([base], rtk, commands) {
  const build = createHash('sha256').update(readFileSync(FILTER)).digest('hex').slice(0, 12);
  const treated = (treatment, b) => ({ ...base, name: treatment, treatment, system: systemText(treatment, b), runner: runTreatedArm });
  const why = rtkWhy(rtk, commands);
  return [{ ...base, runner: runTimed }, treated(COMPACT, `build ${build}`),
    { ...treated(RTK, `rtk ${rtk.version ?? 'none'}, build ${build}`), refuse: () => why }];
}

// Copies each failed result these arms would run again over to <out>/test-output-attempts.json, once:
// { current: [this invocation's run folders], attempts: [{ run, arm, at, why, cost, points }] }. The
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
    attempts.push({ run, arm: arm.name, at: r.at, why: r.why, cost: r.cost ?? null, points: r.quota?.points ?? null });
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
// One session's test and build commands, from its transcript. -> { runs, reruns, logReads, ms }
//   reruns: a command run again with no file written through a tool since it last ran, which is what a
//     model does when it was not shown enough; logReads: calls that name a treated run's full log.
export function transcriptUse(text) {
  const u = { runs: 0, reruns: 0, logReads: 0, ms: null };
  const last = new Map();
  const seen = new Set();
  let writes = 0;
  for (const line of text.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === 'result' && typeof d.duration_ms === 'number') u.ms = (u.ms ?? 0) + d.duration_ms;
    for (const c of d?.type === 'assistant' ? d.message?.content ?? [] : []) {
      if (c?.type !== 'tool_use' || seen.has(c.id)) continue;
      seen.add(c.id);
      if (WRITE_TOOLS.includes(c.name)) { writes += 1; continue; }
      // The transcript may name the command as the model wrote it or as the hook rewrote it.
      const command = unwrapped(String(c.input?.command ?? ''));
      if ([command, String(c.input?.file_path ?? ''), String(c.input?.path ?? '')].some((s) => s.includes(`/${LOGS}/`))) { u.logReads += 1; continue; }
      if (c.name !== 'Bash' || !classify(command)) continue;
      u.runs += 1;
      if (last.get(command) === writes) u.reruns += 1;
      last.set(command, writes);
    }
  }
  return u;
}

const total = (list) => list.reduce((s, x) => s + x, 0);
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
    const records = runs.flatMap((r) => readLines(join(r.dir, LOGS, RUNS_FILE)));
    const treated = records.filter((x) => 'exit' in x);
    const use = runs.map((r) => ({ ...r, use: existsSync(join(r.dir, 'transcript.jsonl')) ? transcriptUse(readFileSync(join(r.dir, 'transcript.jsonl'), 'utf8')) : null }));
    const is = (s) => runs.filter((r) => r.status === s).length;
    return [arm, {
      arm, status: new Map(runs.map((r) => [r.task, r.status])),
      input: new Map(runs.filter((r) => SCORED.has(r.status) && r.result?.tokens).map((r) => [r.task, allInput(r.result.tokens)])),
      accepted: is('accepted'), rejected: is('rejected'), failed: is('failed') + before.length,
      settings: [...new Set(runs.map((r) => `${r.result?.model ?? 'unknown'} at ${r.result?.effort ?? 'unknown'}`))],
      cost: summed([...runs.map((r) => r.result?.cost), ...before.map((a) => a.cost)]),
      points: summed([...runs.map((r) => r.result?.quota?.points), ...before.map((a) => a.points)]),
      minutes: quantile(use.filter((r) => SCORED.has(r.status)).map((r) => r.result?.elapsed_ms ?? r.use?.ms).filter((v) => v != null).map((v) => v / 60000), 0.5),
      commands: total(use.map((r) => r.use?.runs ?? 0)), reruns: total(use.map((r) => r.use?.reruns ?? 0)), logReads: total(use.map((r) => r.use?.logReads ?? 0)),
      treated: treated.length, failing: treated.filter((x) => x.exit !== 0).length, lost: total(treated.map((x) => x.lost ?? 0)),
      fallbacks: tally(treated.map((x) => x.fallback).filter(Boolean)), leftAlone: tally(records.map((x) => x.left_alone).filter(Boolean)),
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
    `${arm.lost} failure line(s) lost over ${arm.failing} failing command(s) treated`, `${accepted(arm)} accepted against ${accepted(base)} on the same ${both.length} task(s)`];
  // With nothing treated, or no failing command among it, the run says nothing of what a filter loses.
  if (pairs.length < BAR.pairs || !arm.treated) return { verdict: 'insufficient evidence', why };
  if (!(now / was <= 1 - BAR.less) || arm.lost > 0 || accepted(arm) < accepted(base)) return { verdict: 'not met', why };
  return { verdict: arm.failing ? 'met' : 'insufficient evidence', why };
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
  ['Model and effort', (a) => a.settings.join(', ')],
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

if (isMain) {
  try {
    const o = parseArgs(process.argv.slice(2));
    if (!o.report) printBench(runTestOutputArms(o, (m) => console.error(m)));
    console.log(renderComparison(armRows(o.out), o));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
