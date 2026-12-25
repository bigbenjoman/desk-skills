// Paired sandbox trials for the model router, prepared and run on this computer only: a frozen plan
// over the approved disagreements the shadow report found, a fixture trial of both arms on a synthetic
// endpoint, and the reports, all in one pilot folder. Nothing here calls a provider or reads a
// credential, and it never writes the machine's bench results ledger.
//
//   node model-router-trial.mjs prepare --spec <spec.json> --tasks <tasks.json> --out <dir> [--audit <audit.json>]
//   node model-router-trial.mjs run     --out <dir> --synthetic <endpoint.json>
//   node model-router-trial.mjs report  --out <dir> [--json]
//   node model-router-trial.mjs freeze  --out <dir> --opus <route id> --kimi <route id> [--days <n>]
//
// freeze runs no trial: it writes <out>/replay.json, the redacted evidence of this repo's last 14 days (or --days)
// that `model-router-report.mjs --replay` compares every routing policy on, the two fixed routes named here
// among them (model-router-freeze.mjs). Evidence already there is never replaced.
//
// spec.json is the person's, written before any outcome: the approved cases and the evidence thresholds.
//   {"seed": <int>, "rubric": "<name>", "shared_cost": "control" | "jev" | "split",
//    "thresholds": {model-router-report.mjs's}, "tuning_fraction": <0 to under 1>,
//    "limits": {"attempt_usd": <n>, "total_usd": <n>, "timeout_s": <int>, "retries": <int>},
//    "cases": [{"attempt": "<shadow attempt id>", "task": "<task id>"}]}
// tasks.json holds each case's frozen input, paths relative to the file:
//   {"tasks": [{"id", "prompt", "base": "<full commit SHA>", "tree": "<directory>", "checks": [{"name", "run": "<shell command>"}]}]}
// audit.json is `model-router-observe.mjs --audit`'s output; without it, this repo's audit join is read.
//
// prepare freezes selection before any outcome: an approved case is selected when its shadow start was
// observed and Jev and control recommended different routes; an approved start that agreed is kept
// unselected, and one with no record, no routes or no task is excluded with why, as is every
// disagreement nobody approved. Of the selected cases, the tuning share (rounded) with the lowest
// seedOf("<seed>:tuning:<case>") are tuning cases, the rest held out. Each case's tree is copied to
// <out>/staged/<case>/ and digested, and each arm's initial request and inputs are digested. The plan,
// in model-router-report.mjs's shape plus these fields, goes to <out>/plan.json with its digest. A plan
// already there is left alone when equal and refused when not, and so is any plan once results exist.
//
// run is a fixture trial: each selected case on both arms, in the bench's seeded arm order, each
// attempt in its own throwaway workspace from the staged tree (the bench's runInWorkspace), with the
// same prompt, checks, time limit and retries, a failed attempt retried up to the plan's retries. The synthetic endpoint answers each
// attempt as its file says:
//   {"cases": {"<case>": {"control" | "jev": [{"status": "completed" | "failed", "why", "write": {"<path>": "<text>"},
//     "observed_route": <route id> | null, "elapsed_ms": <n>, "cost": {"incremental_usd", "subscription_usd"}}]}}}
// An attempt is not started once the known cost so far, each unknown cost counted at the attempt limit,
// leaves no room for another attempt under the total limit. Every attempt is a record in
// <out>/results.jsonl in the report's format. <out>/trial/ is a bench output folder (run.json and runs/,
// the last attempt of each arm), with blind sheets exported by bench-blind.mjs: review and rework are
// not run, so they stay unknown.
//
// report writes <out>/paired-report.txt (model-router-report.mjs's paired evidence and verdict) and the
// bench report under <out>/trial/, whose results line goes to <out>/trial/bench-results.jsonl, and says
// whether the machine's bench results ledger was left byte-identical.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { armOrder, runInWorkspace } from './bench.mjs';
import { exportBlind } from './bench-blind.mjs';
import { resultsPath, writeReport } from './bench-report.mjs';
import { stable } from './desk-ci.mjs';
import { stateDir } from './desk-env.mjs';
import { seedOf } from './lever-stats.mjs';
import { MODEL, PROJECTION_VERSION, QUESTION_VERSION, plain } from './model-router-classify.mjs';
import { readEvidence, writeEvidence } from './model-router-freeze.mjs';
import { ARMS, PLAN_VERSION, agreementOf, pairedReport, planDigest, planInvalid, readResults, renderPaired } from './model-router-report.mjs';
import { AUDIT_VERSION, auditJoin } from './model-router-observe.mjs';
import { parseRoute } from './model-router.mjs';
import { FILE_SAFE, readTasks } from './skill-eval.mjs';

const USAGE = 'usage: model-router-trial.mjs prepare --spec <spec.json> --tasks <tasks.json> --out <dir> [--audit <audit.json>]\n'
  + '       model-router-trial.mjs run --out <dir> --synthetic <endpoint.json>\n'
  + '       model-router-trial.mjs report --out <dir> [--json]\n'
  + '       model-router-trial.mjs freeze --out <dir> --opus <route id> --kimi <route id> [--days <n>]';
const SHA = /^[0-9a-f]{40}$/;
const MAX_RETRIES = 5;
const sha = (data) => createHash('sha256').update(data).digest('hex');
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const readJson = (file, what) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read ${what} ${file}: ${e.message}`); }
};
const inside = (p) => typeof p === 'string' && p && !isAbsolute(p) && !p.split(/[\\/]/).includes('..');

// ---- digests ------------------------------------------------------------------------------------
// A directory's content: each file's path, whether it is executable and its bytes' hash, paths sorted.
// A link is refused, since what it names is outside the tree.
export function treeDigest(dir) {
  const lines = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) throw new Error(`the tree ${dir} holds a link, ${relative(dir, p)}`);
      if (st.isDirectory()) walk(p);
      else lines.push(`${relative(dir, p).split('\\').join('/')}\0${st.mode & 0o111 ? 'x' : '-'}\0${sha(readFileSync(p))}`);
    }
  };
  walk(dir);
  return sha(lines.join('\n'));
}
// What an arm's first request carries: the case's prompt on the arm's route.
export const requestDigest = (prompt, route) => sha(stable({ prompt, route }));
// Everything an attempt starts from: the staged tree, the request, the checks and the time and retry rules.
export const inputDigest = ({ tree, request, checks, limits }) => sha(stable({ tree, request, checks, timeout_s: limits.timeout_s, retries: limits.retries }));

// ---- prepare ------------------------------------------------------------------------------------
// The spec checked.  -> null | why it is invalid
function specInvalid(s) {
  if (!plain(s)) return 'it is not an object';
  if (!Number.isInteger(s.seed)) return 'seed must be an integer';
  if (!num(s.tuning_fraction) || s.tuning_fraction < 0 || s.tuning_fraction >= 1) return 'tuning_fraction must be at least 0 and under 1';
  const l = s.limits;
  if (!plain(l) || !(num(l.attempt_usd) && l.attempt_usd > 0) || !(num(l.total_usd) && l.total_usd >= l.attempt_usd)) return 'limits need attempt_usd above 0 and total_usd at least that';
  if (!Number.isInteger(l.timeout_s) || l.timeout_s < 1) return 'limits.timeout_s must be a whole number of seconds';
  if (!Number.isInteger(l.retries) || l.retries < 0 || l.retries > MAX_RETRIES) return `limits.retries must be 0 to ${MAX_RETRIES}`;
  if (!Array.isArray(s.cases) || !s.cases.length) return 'cases must list the approved cases';
  const seen = new Set();
  for (const c of s.cases) {
    if (!plain(c) || typeof c.attempt !== 'string' || !c.attempt || typeof c.task !== 'string' || !c.task) return 'each case needs an attempt and a task';
    if (seen.has(c.attempt) || seen.has(`task:${c.task}`)) return `${c.attempt} or ${c.task} is approved twice`;
    seen.add(c.attempt).add(`task:${c.task}`);
  }
  return null;
}

// The task set: each task's tree made absolute and its checks checked.
export function loadTrialTasks(file) {
  return readTasks(file, (t) => {
    if (typeof t.base !== 'string' || !SHA.test(t.base)) throw new Error(`task ${t.id}: base must be a full commit SHA`);
    if (!inside(t.tree)) throw new Error(`task ${t.id}: tree must be a directory beside the task set`);
    t.tree = resolve(dirname(file), t.tree);
    if (!existsSync(t.tree) || !lstatSync(t.tree).isDirectory()) throw new Error(`task ${t.id}: no tree at ${t.tree}`);
    if (!Array.isArray(t.checks) || !t.checks.length || !t.checks.every((c) => plain(c) && typeof c.name === 'string' && c.name && typeof c.run === 'string' && c.run.trim())) {
      throw new Error(`task ${t.id}: checks must list at least one { name, run }`);
    }
  });
}

// An observed start's two recommended routes, where both were recommended and read as routes.
const routesOf = (row) => {
  const r = row.recommendations;
  return ['agree', 'disagree'].includes(agreementOf(row)) && parseRoute(r.control.route) && parseRoute(r.jev.route) ? { control: r.control.route, jev: r.jev.route } : null;
};

// The frozen plan, from the spec, the task set and the audit join's rows; nothing is written.
//   -> { plan, staged: [{ id, from }] }
export function buildPlan(spec, tasks, rows) {
  const why = specInvalid(spec);
  if (why) throw new Error(`the spec is invalid: ${why}`);
  const byAttempt = new Map(rows.map((r) => [r.attempt, r]));
  const byTask = new Map(tasks.map((t) => [t.id, t]));
  const approved = new Set(spec.cases.map((c) => c.attempt));
  const limits = { attempt_usd: spec.limits.attempt_usd, total_usd: spec.limits.total_usd, timeout_s: spec.limits.timeout_s, retries: spec.limits.retries };
  const cases = [];
  const excluded = [];
  for (const a of spec.cases) {
    const row = byAttempt.get(a.attempt);
    const task = byTask.get(a.task);
    const cls = row ? agreementOf(row) : null;
    const routes = cls ? routesOf(row) : null;
    const out = !row ? 'no_shadow_record' : !cls ? 'not_observed' : !routes ? 'no_routes' : !task ? 'no_task' : null;
    if (out) { excluded.push({ attempt: a.attempt, task: a.task, why: out }); continue; }
    if (!FILE_SAFE.test(task.id)) throw new Error(`task id ${task.id} cannot name a staged folder`);
    const disagree = cls === 'disagree';
    const tree = treeDigest(task.tree);
    const requests = Object.fromEntries(ARMS.map((arm) => [arm, requestDigest(task.prompt, routes[arm])]));
    cases.push({
      id: task.id, tier: row.tier ?? 'unknown', eligible: disagree, selected: disagree, set: 'held_out',
      ...(disagree ? {} : { why: 'routes_agree' }),
      source: { attempt: a.attempt, ticket: row.ticket ?? null, decision_id: row.decision_id ?? null }, policy_digest: row.policy_digest ?? null,
      routes, base: task.base, tree, checks: task.checks.map((c) => ({ name: c.name, run: c.run })), requests,
      inputs: Object.fromEntries(ARMS.map((arm) => [arm, inputDigest({ tree, request: requests[arm], checks: task.checks.map((c) => ({ name: c.name, run: c.run })), limits })])),
    });
  }
  for (const r of rows) {
    if (agreementOf(r) === 'disagree' && !approved.has(r.attempt)) excluded.push({ attempt: r.attempt, task: null, why: 'not_approved' });
  }
  const selected = cases.filter((c) => c.selected).sort((x, y) => seedOf(`${spec.seed}:tuning:${x.id}`) - seedOf(`${spec.seed}:tuning:${y.id}`) || (x.id < y.id ? -1 : 1));
  for (const c of selected.slice(0, Math.round(spec.tuning_fraction * selected.length))) c.set = 'tuning';
  cases.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  excluded.sort((x, y) => (x.attempt < y.attempt ? -1 : 1));
  const plan = {
    v: PLAN_VERSION, seed: spec.seed, rubric: spec.rubric, shared_cost: spec.shared_cost, thresholds: spec.thresholds,
    rules: { selection: 'approved, observed, and Jev and control recommended different routes', tuning_fraction: spec.tuning_fraction,
      tuning_draw: 'the rounded tuning share of selected cases with the lowest seedOf("<seed>:tuning:<case>")' },
    limits,
    versions: { plan: PLAN_VERSION, audit: AUDIT_VERSION, projection: PROJECTION_VERSION, question: QUESTION_VERSION, classifier: MODEL,
      policies: [...new Set(cases.map((c) => c.policy_digest).filter(Boolean))].sort() },
    cases, excluded,
  };
  plan.digest = planDigest(plan);
  const invalid = planInvalid(plan);
  if (invalid) throw new Error(`the plan would be invalid: ${invalid}`);
  return { plan, staged: cases.map((c) => ({ id: c.id, from: byTask.get(c.id).tree })) };
}

export const planPath = (out) => join(out, 'plan.json');
export const resultsFile = (out) => join(out, 'results.jsonl');
export const trialDir = (out) => join(out, 'trial');

// Freezes the plan in `out`.  -> { plan, path, unchanged }
export function prepare({ spec, tasks, out, audit = null }) {
  if (existsSync(resultsFile(out))) throw new Error(`refusing to prepare: ${resultsFile(out)} already holds outcomes, and a plan is frozen before any`);
  const list = loadTrialTasks(tasks);
  const read = audit ? readJson(audit, 'the audit join') : auditJoin(stateDir(), { key: null });
  if (!Array.isArray(read)) throw new Error('the audit join is not a list of starts');
  const { plan, staged } = buildPlan(readJson(spec, 'the spec'), list, read);
  const path = planPath(out);
  if (existsSync(path)) {
    const had = readJson(path, 'the plan');
    if (had.digest === plan.digest) return { plan, path, unchanged: true };
    throw new Error(`refusing to prepare: ${path} holds another frozen plan (${had.digest}); use another --out`);
  }
  mkdirSync(out, { recursive: true });
  const byId = new Map(list.map((t) => [t.id, t]));
  for (const s of staged) {
    const dest = join(out, 'staged', s.id);
    rmSync(dest, { recursive: true, force: true });
    cpSync(s.from, dest, { recursive: true });
    if (treeDigest(dest) !== plan.cases.find((c) => c.id === s.id).tree) throw new Error(`the tree of ${s.id} changed while it was staged`);
  }
  const frozen = plan.cases.map((c) => ({ id: c.id, prompt: byId.get(c.id).prompt, base: c.base, tree: join('staged', c.id), checks: c.checks }));
  writeFileSync(join(out, 'tasks.json'), `${JSON.stringify({ tasks: frozen }, null, 2)}\n`);
  writeFileSync(path, `${JSON.stringify(plan, null, 2)}\n`);
  return { plan, path, unchanged: false };
}

// ---- the fixture trial --------------------------------------------------------------------------
// The synthetic endpoint, in the bench runner's call shape: each call answers the case's arm's next
// attempt from its file, writing what that attempt writes, and logs the request it was sent.
//   -> runner(task, arm, wt, settings, opts, dir) -> { ok, why, cost, observed_route, elapsed_ms }
export function syntheticRunner(endpoint, log = null) {
  if (!plain(endpoint) || !plain(endpoint.cases)) throw new Error('the synthetic endpoint file has no cases object');
  return (task, arm, wt, _settings, opts) => {
    if (log) writeFileSync(log, `${JSON.stringify({ case: task.id, arm: arm.name, attempt: arm.attempt, wt, route: arm.route, prompt: sha(task.prompt), tree: treeDigest(wt), timeout_s: opts.timeout })}\n`, { flag: 'a' });
    const step = endpoint.cases[task.id]?.[arm.name]?.[arm.attempt - 1];
    if (!plain(step)) return { ok: false, why: `the synthetic endpoint has no attempt ${arm.attempt} for ${task.id} (${arm.name})`, cost: null, observed_route: null, elapsed_ms: null };
    for (const [f, text] of Object.entries(step.write ?? {})) {
      if (!inside(f) || typeof text !== 'string') throw new Error(`the synthetic endpoint writes outside the workspace: ${f}`);
      mkdirSync(dirname(join(wt, f)), { recursive: true });
      writeFileSync(join(wt, f), text);
    }
    return { ok: step.status !== 'failed', why: step.why ?? null, cost: step.cost ?? null,
      observed_route: Object.hasOwn(step, 'observed_route') ? step.observed_route : arm.route, elapsed_ms: num(step.elapsed_ms) ? step.elapsed_ms : null };
  };
}

// The case's checks in the workspace, their output to check-output.log in `dir`. `wrap` puts each
// check's command inside a containment adapter (model-router-paid.mjs).  -> { status, why? }
function runChecks(checks, wt, timeoutS, dir, wrap = (argv) => argv) {
  const log = [];
  let failed = false;
  for (const c of checks) {
    const [cmd, ...args] = wrap(['sh', '-c', c.run], { wt });
    const r = spawnSync(cmd, args, { cwd: wt, encoding: 'utf8', timeout: timeoutS * 1000, env: { PATH: process.env.PATH, HOME: wt } });
    log.push(`$ ${c.run}\n${r.stdout ?? ''}${r.stderr ?? ''}\nexit ${r.status ?? r.signal}\n`);
    writeFileSync(join(dir, 'check-output.log'), log.join('\n'));
    if (r.status === null) return { status: 'failed', why: 'the checks did not finish' };
    if (r.status !== 0) failed = true;
  }
  return failed ? { status: 'rejected', why: 'a check failed' } : { status: 'accepted', why: null };
}

// One attempt of one arm in a fresh workspace from the staged tree, through the bench's run lifecycle.
// The workspace's git repository is kept beside it, so the workspace holds only the tree. The runner is
// given the attempt's observed digests (`opts.observed`: the workspace's tree, the request and the
// input digest they make) before it starts; `wrap` contains the checks (runChecks).
//   -> { record, result, dir }
export function attemptOnce({ plan, c, task, arm, attempt, staged, out, runner, wrap }) {
  const route = c.routes[arm];
  const dir = join(trialDir(out), 'runs', `${c.id}.${arm}.a${attempt}`);
  const parts = parseRoute(route);
  let input = null;
  let observed = null;
  let r = {};
  const result = runInWorkspace({ dir, prefix: 'desk-trial-',
    result: { task: c.id, arm, attempt, model: parts.model, effort: parts.effort, status: 'failed', why: null, cost: null, tokens: null, attempts: [], ran_at: null },
    setup: (wt, parent) => {
      cpSync(staged, wt, { recursive: true });
      observed = { tree: treeDigest(wt), request: requestDigest(task.prompt, route) };
      input = inputDigest({ tree: observed.tree, request: observed.request, checks: c.checks, limits: plan.limits });
      observed.input = input;
      const env = { PATH: process.env.PATH, HOME: parent, GIT_CONFIG_NOSYSTEM: '1', GIT_DIR: join(parent, 'git'), GIT_WORK_TREE: wt,
        GIT_AUTHOR_NAME: 'trial', GIT_AUTHOR_EMAIL: 'trial@localhost', GIT_COMMITTER_NAME: 'trial', GIT_COMMITTER_EMAIL: 'trial@localhost' };
      for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '--allow-empty', '-m', 'staged']]) {
        const g = spawnSync('git', args, { cwd: wt, encoding: 'utf8', env });
        if (g.status !== 0) throw new Error(`git ${args[0]} failed: ${(g.stderr || '').trim()}`);
      }
      return { baseline: 'HEAD', env };
    },
    run: (wt) => {
      r = runner(task, { name: arm, route, attempt }, wt, null, { timeout: plan.limits.timeout_s, observed }, dir);
      return { ok: r.ok, fields: { why: r.ok ? null : r.why ?? 'the attempt failed', cost: plain(r.cost) ? r.cost.incremental_usd ?? null : null } };
    },
    score: (wt) => runChecks(c.checks, wt, plan.limits.timeout_s, dir, wrap) });
  const completed = result.status === 'accepted' || result.status === 'rejected';
  const record = { v: PLAN_VERSION, plan_digest: plan.digest, id: `${c.id}.${arm}.${attempt}.build`, case: c.id, arm, attempt, phase: 'build',
    requested_route: route, observed_route: r.observed_route ?? null, input_digest: input, status: completed ? 'completed' : 'failed',
    accepted: completed ? result.status === 'accepted' : null, rubric: plan.rubric, rework: null, elapsed_ms: r.elapsed_ms ?? null,
    cost: plain(r.cost) ? { incremental_usd: r.cost.incremental_usd ?? null, subscription_usd: r.cost.subscription_usd ?? null } : null };
  return { record, result, dir, observed, run: r };
}

// A frozen plan read back and checked.
export function readPlan(out) {
  const plan = readJson(planPath(out), 'the plan');
  const invalid = planInvalid(plan);
  if (invalid) throw new Error(`the plan ${planPath(out)} is invalid: ${invalid}`);
  if (plan.digest !== planDigest(plan)) throw new Error(`the plan ${planPath(out)} no longer matches its digest`);
  return plan;
}

// The fixture trial.  -> { records, stopped, path }
export function runTrial({ out, synthetic }, { runner = null } = {}) {
  const plan = readPlan(out);
  if (existsSync(resultsFile(out))) throw new Error(`refusing to run: ${resultsFile(out)} already holds this trial's outcomes`);
  const tasks = new Map(loadTrialTasks(join(out, 'tasks.json')).map((t) => [t.id, t]));
  const cases = plan.cases.filter((c) => c.selected);
  for (const c of cases) {
    const task = tasks.get(c.id);
    if (!task) throw new Error(`refusing to run: the staged tasks have no ${c.id}`);
    if (treeDigest(task.tree) !== c.tree) throw new Error(`refusing to run: the staged tree of ${c.id} changed after the plan was frozen`);
    if (ARMS.some((a) => requestDigest(task.prompt, c.routes[a]) !== c.requests?.[a])) throw new Error(`refusing to run: the staged prompt of ${c.id} changed after the plan was frozen`);
  }
  mkdirSync(join(trialDir(out), 'runs'), { recursive: true });
  const run = runner ?? syntheticRunner(readJson(synthetic, 'the synthetic endpoint'), join(trialDir(out), 'endpoint.jsonl'));
  const { attempt_usd: perAttempt, total_usd: total, retries } = plan.limits;
  let exposed = 0;
  let stopped = null;
  const records = [];
  const report = [];
  for (const c of cases) {
    const task = tasks.get(c.id);
    const order = armOrder(ARMS.map((name) => ({ name })), plan.seed, c.id).map((a) => a.name);
    const runs = [];
    for (const arm of order) {
      let last = null;
      for (let attempt = 1; attempt <= 1 + retries; attempt++) {
        if (exposed + perAttempt > total + 1e-9) { stopped ??= `the total exposure limit of ${total} USD leaves no room for another attempt at ${perAttempt}`; break; }
        last = attemptOnce({ plan, c, task, arm, attempt, staged: task.tree, out, runner: run });
        records.push(last.record);
        exposed += num(last.record.cost?.incremental_usd) ? last.record.cost.incremental_usd : perAttempt;
        if (last.record.status === 'completed') break;
      }
      runs.push(last ? { arm, status: last.result.status, why: last.result.why, dir: last.dir } : { arm, status: 'not run', why: stopped, dir: null });
    }
    report.push({ task: c.id, order, runs });
  }
  writeFileSync(resultsFile(out), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(trialDir(out), 'run.json'), `${JSON.stringify({ seed: String(plan.seed), plan_digest: plan.digest, tasks: report, ...(stopped ? { stopped } : {}) }, null, 2)}\n`);
  if (report.length) exportBlind({ tasks: join(out, 'tasks.json'), out: trialDir(out), dest: join(trialDir(out), 'blind') });
  return { records, stopped, path: resultsFile(out) };
}

// ---- the report ---------------------------------------------------------------------------------
const fileHash = (path) => (existsSync(path) ? sha(readFileSync(path)) : null);

// The paired report and the bench report, both in the pilot folder.  -> { paired, lines, bench, ledger }
export function reportTrial({ out }) {
  const ledger = resultsPath();
  const before = fileHash(ledger);
  const plan = readJson(planPath(out), 'the plan');
  const results = existsSync(resultsFile(out)) ? readResults(readFileSync(resultsFile(out), 'utf8')) : { records: [], unreadable: 0 };
  const paired = pairedReport(plan, results);
  const lines = renderPaired(paired);
  writeFileSync(join(out, 'paired-report.txt'), `${lines.join('\n')}\n`);
  const t = trialDir(out);
  const bench = existsSync(join(t, 'run.json'))
    ? writeReport({ tasks: join(out, 'tasks.json'), out: t, blind: join(t, 'blind'), baseline: join(t, 'phase0-baseline.txt'), plans: join(t, 'plans.json') },
      { results: join(t, 'bench-results.jsonl') }).path
    : null;
  const after = fileHash(ledger);
  return { paired, lines, bench, ledger: { path: ledger, unchanged: before === after } };
}

// ---- the command --------------------------------------------------------------------------------
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const flags = { prepare: ['--spec', '--tasks', '--out', '--audit'], run: ['--out', '--synthetic'], report: ['--out', '--json'], freeze: ['--out', '--opus', '--kimi', '--days'] }[cmd];
  if (!flags) throw new Error(USAGE);
  const o = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i];
    if (!flags.includes(f)) throw new Error(`unknown argument ${f}\n${USAGE}`);
    if (f === '--json') { o.json = true; continue; }
    if (i + 1 >= rest.length) throw new Error(`${f} needs a value`);
    const v = rest[++i];
    o[f.slice(2)] = ['--opus', '--kimi'].includes(f) ? v : f === '--days' ? Number(v) : resolve(v);
  }
  const need = { prepare: ['spec', 'tasks', 'out'], run: ['out', 'synthetic'], report: ['out'], freeze: ['out', 'opus', 'kimi'] }[cmd].filter((k) => !o[k]);
  if (need.length) throw new Error(`${cmd} needs --${need.join(' and --')}\n${USAGE}`);
  if (o.days !== undefined && !(Number.isInteger(o.days) && o.days > 0 && o.days <= 90)) throw new Error(`--days must be a whole number from 1 to 90\n${USAGE}`);
  return o;
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  try {
    const o = parseArgs(process.argv.slice(2));
    if (o.cmd === 'prepare') {
      const r = prepare(o);
      const sel = r.plan.cases.filter((c) => c.selected);
      console.log(`plan ${r.plan.digest}${r.unchanged ? ' (already frozen, unchanged)' : ''}: ${r.path}`);
      console.log(`  ${r.plan.cases.length} approved case(s), ${sel.length} selected (${sel.filter((c) => c.set === 'held_out').length} held out, ${sel.filter((c) => c.set === 'tuning').length} tuning), ${r.plan.excluded.length} excluded`);
      for (const x of r.plan.excluded) console.log(`  excluded ${x.attempt}${x.task ? ` (${x.task})` : ''}: ${x.why}`);
    } else if (o.cmd === 'run') {
      const r = runTrial(o);
      console.log(`${r.records.length} attempt record(s): ${r.path}`);
      if (r.stopped) console.log(`stopped: ${r.stopped}`);
    } else if (o.cmd === 'freeze') {
      const evidence = readEvidence({ fixed: { opus: o.opus, kimi: o.kimi }, days: o.days });
      const path = writeEvidence(o.out, evidence);
      console.log(`evidence ${evidence.digest}: ${path}\n  ${evidence.cases.length} ticket(s), ${evidence.cases.filter((c) => c.settled).length} finished, records reaching ${evidence.window.covered_days} of ${evidence.window.days} days`);
    } else {
      const r = reportTrial(o);
      if (o.json) console.log(JSON.stringify({ paired: r.paired, bench: r.bench, ledger: r.ledger }, null, 2));
      else console.log([...r.lines, '', `bench report: ${r.bench ?? 'none, no trial has run'}`].join('\n'));
      console.error(`live bench results ledger ${r.ledger.path}: ${r.ledger.unchanged ? 'byte-identical' : 'CHANGED'}`);
      if (!r.ledger.unchanged) process.exit(1);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
