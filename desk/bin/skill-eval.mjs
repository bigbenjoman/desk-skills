// Runs a task set twice per task, once with a skill loaded and once without it, scores each run
// against the task's pass/fail checks, and writes a side-by-side report ending in one verdict:
// keep (the skill arm passed more checks), trim (the same number) or drop (fewer).
//
//   node skill-eval.mjs --skill <name|dir> --tasks <file.json> --max-budget-usd <usd>
//                       [--total-budget-usd <usd>] [--skills-dir <dir>] [--out <dir>]
//                       [--timeout <seconds>] [--model <model>]
//
// The task set is JSON: {"tasks": [{"id", "prompt", "checks": [{"name", <one of contains | absent |
// matches>: "<text or regex>"}]}]}. Checks read the run's final reply. Both arms run `claude -p` with
// no setting sources, so the user's installed skills reach neither; the skill arm alone gets the
// skill's SKILL.md appended to its system prompt and its directory readable. --max-budget-usd is
// each run's ceiling, handed to claude. A run that errors, exceeds its budget or times out is failed
// for that arm and counts neither as a pass nor as a fail.
//
// --model is Opus (the default), Sonnet or Haiku, by family or by any version of one, and runs that
// family's newest model (claude-policy.mjs fixedClaude); any other is refused before a run. The report
// gives the model each run reported, and a run on another family's model is failed.
//
// --total-budget-usd (default 5) caps the whole eval, as claude's reported cost: a task starts only
// while both its runs fit under it at their ceiling, and a run that reports no cost counts as its
// ceiling. A task left unstarted is listed as not run, and the report then gives no verdict.
//
// With --finders it is the finder eval instead (finder-eval.mjs): reviewed PRs replayed at their
// recorded heads through review seats, each scored on recall of known P0 and P1 findings and false
// positives after refutation, against the eval file's pass rule.
import { CLAUDE_FAMILIES, claudeModel, fixedClaude, otherModel } from './claude-policy.mjs';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve, basename } from 'node:path';
import { isMain } from './is-main.mjs';

export const ARMS = Object.freeze(['skill', 'base']);
const CHECK_KINDS = Object.freeze(['contains', 'absent', 'matches']);
const DEFAULT_TOTAL_USD = 5;
const USAGE = 'usage: skill-eval.mjs --skill <name|dir> --tasks <file.json> --max-budget-usd <usd> [--total-budget-usd <usd>] [--skills-dir <dir>] [--out <dir>] [--timeout <seconds>] [--model <model>]';
export const USD = /^\d+(\.\d+)?$/;

// argv -> options. Throws, naming the flag, on anything missing or malformed; the budget is checked
// first so no run can start without one.
export function parseArgs(argv) {
  const o = { skillsDir: 'skills', timeout: 600, total: String(DEFAULT_TOTAL_USD) };
  const names = { '--skill': 'skill', '--tasks': 'tasks', '--max-budget-usd': 'budget', '--total-budget-usd': 'total', '--skills-dir': 'skillsDir', '--out': 'out', '--timeout': 'timeout', '--model': 'model' };
  for (let i = 0; i < argv.length; i++) {
    const key = names[argv[i]];
    if (!key) throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    o[key] = argv[++i];
  }
  if (o.budget == null) throw new Error('refusing to start: --max-budget-usd <usd> is required (the spend ceiling for each claude run)');
  if (!USD.test(o.budget) || !(Number(o.budget) > 0)) throw new Error(`--max-budget-usd must be a positive number of USD, not ${o.budget}`);
  if (!USD.test(o.total) || !(Number(o.total) > 0)) throw new Error(`--total-budget-usd must be a positive number of USD, not ${o.total}`);
  if (2 * Number(o.budget) > Number(o.total)) throw new Error(`--total-budget-usd ${o.total} cannot fit one task: each task runs twice at up to --max-budget-usd ${o.budget}`);
  if (!o.skill) throw new Error(`--skill is required\n${USAGE}`);
  if (!o.tasks) throw new Error(`--tasks is required\n${USAGE}`);
  if (!/^\d+$/.test(String(o.timeout)) || !(Number(o.timeout) > 0)) throw new Error(`--timeout must be a positive number of seconds, not ${o.timeout}`);
  o.timeout = Number(o.timeout);
  return o;
}

// A skill directory (one holding SKILL.md) given directly, or <skillsDir>/<name>.
export function resolveSkill(skill, skillsDir) {
  const dir = existsSync(join(skill, 'SKILL.md')) ? skill : join(skillsDir, skill);
  if (!existsSync(join(dir, 'SKILL.md'))) throw new Error(`no SKILL.md for skill ${skill} (looked in ${skill} and ${dir})`);
  return { name: basename(resolve(dir)), dir: resolve(dir) };
}

export const FILE_SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// A task set's tasks, each with a unique file-safe id and a prompt, and then whatever `each` checks.
export function readTasks(file, each) {
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read task set ${file}: ${e.message}`); }
  const tasks = data?.tasks;
  if (!Array.isArray(tasks) || !tasks.length) throw new Error(`task set ${file} has no "tasks" array`);
  const seen = new Set();
  for (const t of tasks) {
    if (typeof t?.id !== 'string' || !FILE_SAFE.test(t.id)) throw new Error(`task id ${JSON.stringify(t?.id)} must be letters, digits, ., _ or -`);
    if (seen.has(t.id)) throw new Error(`task id ${t.id} appears twice`);
    seen.add(t.id);
    if (typeof t.prompt !== 'string' || !t.prompt.trim()) throw new Error(`task ${t.id} has no prompt`);
    each(t);
  }
  return tasks;
}

// The task set, validated: readTasks, and at least one check of a known kind per task.
export function loadTasks(file) {
  return readTasks(file, (t) => {
    if (!Array.isArray(t.checks) || !t.checks.length) throw new Error(`task ${t.id} has no checks`);
    for (const c of t.checks) {
      const kinds = CHECK_KINDS.filter((k) => typeof c?.[k] === 'string');
      if (typeof c?.name !== 'string' || kinds.length !== 1) throw new Error(`task ${t.id}: each check needs a name and exactly one of ${CHECK_KINDS.join(', ')}`);
      if (kinds[0] === 'matches') {
        try { new RegExp(c.matches); } catch (e) { throw new Error(`task ${t.id} check ${c.name}: ${e.message}`); }
      }
    }
  });
}

// Whether one check passes against a reply.
export function checkPasses(check, reply) {
  if (typeof check.contains === 'string') return reply.includes(check.contains);
  if (typeof check.absent === 'string') return !reply.includes(check.absent);
  return new RegExp(check.matches).test(reply);
}

// Throws, opening with `what`, on a model of no family a Claude session may run on (Fable is none). No model is Opus.
export function needFamily(what, model) {
  if (!claudeModel(model)) throw new Error(`refusing to start: ${what} is of no family a Claude session may run on (${CLAUDE_FAMILIES.join(', ')})`);
}

// The result claude printed last, or null.
const lastResult = (stdout) => { try { return JSON.parse(String(stdout).trim().split('\n').pop()); } catch { return null; } };

// One finished claude process -> {ok, reply, why, cost}. Anything other than a successful JSON
// result is failed, with the reason. cost is claude's total_cost_usd, or null when it gave none.
export function readRun({ status, signal, error, stdout }, timeout) {
  const r = lastResult(stdout);
  const cost = typeof r?.total_cost_usd === 'number' ? r.total_cost_usd : null;
  if (error?.code === 'ETIMEDOUT') return { ok: false, why: `timed out after ${timeout}s`, cost };
  if (error) return { ok: false, why: `could not run claude: ${error.message}`, cost };
  if (signal) return { ok: false, why: `killed by ${signal}`, cost };
  if (status !== 0) return { ok: false, why: `claude exited ${status}${r?.subtype ? ` (${r.subtype})` : ''}`, cost };
  if (!r || typeof r.result !== 'string') return { ok: false, why: 'claude printed no result', cost };
  if (r.is_error || (r.subtype && r.subtype !== 'success')) return { ok: false, why: `claude reported ${r.subtype || 'an error'}`, cost };
  return { ok: true, reply: r.result, cost };
}

// readRun's verdict for a call started on `family`, with `model`, the model of it that the result says
// ran (null when it names none). A run on another family's model, or one that answered without naming
// its model, is failed.
export function readFamilyRun(proc, timeout, family) {
  const run = readRun(proc, timeout);
  const ran = Object.keys(lastResult(proc.stdout)?.modelUsage ?? {}).filter((m) => m !== '<synthetic>');
  const model = ran.filter((m) => claudeModel(m) === family).join(', ') || null;
  if (!otherModel(ran, family, { answered: run.ok })) return { ...run, model };
  return { ok: false, why: ran.length ? `it ran on ${ran.join(', ')}, not ${family} alone` : `the result names no model, so it cannot be told to have run on ${family}`, cost: run.cost, model: ran.join(', ') || null };
}

// The claude arguments for one arm. The base arm differs only by not having the skill. `format` and
// `extra` are the bench's: its runs stream their transcript and carry their own settings.
export function claudeArgs({ prompt, arm, skill, budget, model, effort, format = 'json', extra = [] }) {
  const args = ['-p', prompt, '--output-format', format, '--setting-sources', '', '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--max-budget-usd', String(budget), ...extra];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (arm === 'skill') {
    const body = readFileSync(join(skill.dir, 'SKILL.md'), 'utf8');
    args.push('--add-dir', skill.dir, '--append-system-prompt',
      `The ${skill.name} skill is loaded. Its SKILL.md follows; files it refers to are under ${skill.dir}.\n\n${body}`);
  }
  return args;
}

// Per arm: checks passed and failed over the runs that finished, and the runs that failed. A task
// that was not run (null) counts in neither.
export function totals(results) {
  const t = Object.fromEntries(ARMS.map((a) => [a, { passed: 0, failed: 0, runsFailed: 0 }]));
  for (const r of results) {
    if (!r) continue;
    for (const a of ARMS) {
      const run = r[a];
      if (!run.ok) { t[a].runsFailed++; continue; }
      for (const pass of run.checks) pass ? t[a].passed++ : t[a].failed++;
    }
  }
  return t;
}

export function verdict(t) {
  if (t.skill.passed > t.base.passed) return 'keep';
  if (t.skill.passed < t.base.passed) return 'drop';
  return 'trim';
}

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

const usd = (n) => `$${n.toFixed(2)}`;

// The markdown report. Transcript links are relative to the report's directory. A null result is a
// task the whole-run budget left unstarted; any such task means no verdict.
export function renderReport({ skill, tasksFile, tasks, results, budget, timeout, total, spent }) {
  const t = totals(results);
  const notRun = tasks.filter((_, i) => !results[i]).map((task) => task.id);
  const v = notRun.length ? null : verdict(t);
  const head = (a) => (a === 'skill' ? `With ${skill.name}` : 'Without');
  const out = [`# Skill eval: ${skill.name}`, '',
    `Task set \`${tasksFile}\` · ${tasks.length} task${tasks.length === 1 ? '' : 's'} · $${budget} ceiling per run · ${timeout}s timeout per run`, '',
    `Spent ${usd(spent)} of the $${total} whole-run budget. The figure is claude's reported cost: on a claude.ai subscription it is plan usage, not a charge.`, ''];
  tasks.forEach((task, i) => {
    const r = results[i];
    if (!r) { out.push(`## ${task.id}`, '', 'Not run: the whole-run budget could not fit both of its runs.', ''); return; }
    out.push(`## ${task.id}`, '', `| Check | ${head('skill')} | ${head('base')} |`, '|---|---|---|');
    task.checks.forEach((c, j) => {
      const res = ARMS.map((a) => (r[a].ok ? (r[a].checks[j] ? 'pass' : 'fail') : '—'));
      out.push(`| ${cell(c.name)} | ${res.join(' | ')} |`);
    });
    const runCell = (a) => (r[a].ok ? `ok ([transcript](${r[a].transcript}))` : `failed: ${cell(r[a].why)} ([transcript](${r[a].transcript}))`);
    out.push(`| run | ${runCell('skill')} | ${runCell('base')} |`, `| model that ran | ${ARMS.map((a) => cell(r[a].model ?? 'not reported')).join(' | ')} |`, '');
  });
  out.push('## Totals', '', `| | ${head('skill')} | ${head('base')} |`, '|---|---|---|',
    `| Checks passed | ${t.skill.passed} | ${t.base.passed} |`,
    `| Checks failed | ${t.skill.failed} | ${t.base.failed} |`,
    `| Runs failed (not counted) | ${t.skill.runsFailed} | ${t.base.runsFailed} |`, '');
  out.push('## Verdict', '');
  if (!v) {
    out.push(`No verdict: the $${total} whole-run budget ran out with ${notRun.length} of ${tasks.length} task${tasks.length === 1 ? '' : 's'} not run, so the arms were not compared on the whole set. Not run:`, '');
    notRun.forEach((id) => out.push(`- ${id}`));
    return { text: `${out.join('\n')}\n`, verdict: null, totals: t, notRun };
  }
  if (t.skill.runsFailed || t.base.runsFailed) {
    out.push(`${t.skill.runsFailed + t.base.runsFailed} run(s) failed and are not counted, so this verdict rests on the runs that finished.`, '');
  }
  if (v === 'trim') {
    out.push('Both arms passed the same number of checks. Read the transcripts for prose the model follows without the skill:', '');
    tasks.forEach((task, i) => out.push(`- ${task.id}: [with](${results[i].skill.transcript}) · [without](${results[i].base.transcript})`));
    out.push('');
  }
  const why = { keep: 'the skill arm passed more checks', trim: 'both arms passed the same number of checks', drop: 'the skill arm passed fewer checks' }[v];
  out.push(`Verdict: ${skill.name}: **${v}** (${why}: ${t.skill.passed} with, ${t.base.passed} without)`);
  return { text: `${out.join('\n')}\n`, verdict: v, totals: t, notRun };
}

// Runs every task in both arms, writes transcripts and report.md under opts.out, returns the report.
export function runEval(opts, log = () => {}) {
  needFamily(`--model ${opts.model}`, opts.model);
  const skill = resolveSkill(opts.skill, opts.skillsDir);
  const tasks = loadTasks(opts.tasks);
  const out = resolve(opts.out || `skill-eval-${skill.name}-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}`);
  mkdirSync(join(out, 'transcripts'), { recursive: true });
  const budget = Number(opts.budget), total = Number(opts.total);
  let spent = 0;
  const results = tasks.map((task) => {
    if (spent + 2 * budget > total + 1e-9) { log(`skip ${task.id}: ${usd(spent)} of $${total} spent`); return null; }
    const r = {};
    for (const arm of ARMS) {
      // A fresh empty directory per run, so neither arm reads this repo or the other arm's output.
      const cwd = join(out, 'work', `${task.id}.${arm}`);
      mkdirSync(cwd, { recursive: true });
      log(`run ${task.id} (${arm})`);
      const call = fixedClaude(claudeArgs({ prompt: task.prompt, arm, skill, budget: opts.budget, model: opts.model }));
      const proc = spawnSync('claude', call.args, {
        cwd, env: call.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: opts.timeout * 1000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024,
      });
      const transcript = join('transcripts', `${task.id}.${arm}.json`);
      writeFileSync(join(out, transcript), `${proc.stdout || ''}${proc.stderr ? `\n--- stderr ---\n${proc.stderr}` : ''}`);
      const run = readFamilyRun(proc, opts.timeout, call.model);
      spent += run.cost ?? budget;
      r[arm] = { ...run, transcript, checks: run.ok ? task.checks.map((c) => checkPasses(c, run.reply)) : [] };
    }
    return r;
  });
  const report = renderReport({ skill, tasksFile: opts.tasks, tasks, results, budget: opts.budget, timeout: opts.timeout, total: opts.total, spent });
  writeFileSync(join(out, 'report.md'), report.text);
  return { ...report, path: join(out, 'report.md') };
}

const asCommand = isMain(import.meta.url, process.argv[1]);

if (asCommand && process.argv.includes('--finders')) {
  import('./finder-eval.mjs').then((m) => m.main(process.argv.slice(2)));
} else if (asCommand) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const r = runEval(opts, (m) => console.error(m));
    console.log(`report: ${r.path}`);
    console.log(r.verdict ? `verdict: ${r.verdict}` : `verdict: none (not run: ${r.notRun.join(', ')})`);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
