// Baseline checks: the typecheck and lint errors a batch base already has, so a worker's check fails
// only on errors its branch adds.
//
// With config §4 "Baseline checks" on and a batch base, pass.mjs records the base's §4 Typecheck and
// Lint output in the base worktree before a pass spawns, whenever the base has moved since the last
// record; where it can, only the files changed since are linted again (baselineLint). A worker runs `desk-env baseline typecheck|lint`, which runs the same commands in its own
// worktree and compares; for Lint, §4 Related lint on the changed files where `desk-env lint-scope`
// would, compared against the Lint record of the same directory (lintPlan, entryFor). Errors are counted per file, rule and message, never by line number, so an
// edit that moves a recorded error is not a new one, and a second identical error in one file is.
// Output the comparison cannot read, on either side, falls back to the full check and says so. CI and
// the pre-push hook keep running the full checks.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { lintRuns } from './lint-scope.mjs';
import { nearestDir, parseNameStatus } from './test-scope.mjs';

// How run-for.mjs ends a command that ran out of time: this exit code, and this line on stderr.
export const RUN_FOR_STOPPED = 124;
export const stoppedLine = (ms) => `run-for.mjs: stopped after ${ms} ms`;

// Each check and the §4 row it runs; the lock each takes is desk-env's lockFor(row).
export const CHECKS = { typecheck: 'typecheck-cmd', lint: 'lint-cmd' };

// ---- parsers -------------------------------------------------------------------------------------
// Each takes a run's combined output and returns { problems: [{ file, line, rule, message }], total }
// (`total` is the count the tool's own summary states, or null), or null when the output is not that
// tool's.

// tsc, plain (`src/a.ts(3,5): error TS2322: …`) and --pretty (`src/a.ts:3:5 - error TS2322: …`). An
// error with no file (`error TS5058: …`) is a config error, kept with an empty file. The indented
// lines straight after an error elaborate it, and are part of its message.
export function parseTsc(out) {
  const problems = [];
  let total = null;
  let last = null;
  const plain = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/;
  const pretty = /^(.+?):(\d+):\d+ - error (TS\d+): (.*)$/;
  const bare = /^error (TS\d+): (.*)$/;
  for (const raw of String(out).split('\n')) {
    const l = raw.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
    const m = plain.exec(l) ?? pretty.exec(l);
    if (m) { last = { file: m[1], line: Number(m[2]), rule: m[3], message: m[4].trim() }; problems.push(last); continue; }
    const b = bare.exec(l);
    if (b) { last = { file: '', line: 0, rule: b[1], message: b[2].trim() }; problems.push(last); continue; }
    if (last && /^ {2,}\S/.test(l)) { last.message += ` ${l.trim()}`; continue; }
    last = null;
    const f = /^Found (\d+) errors?\b/.exec(l);
    if (f) total = Number(f[1]);
  }
  return problems.length || total != null ? { problems, total } : null;
}

// ESLint's default (stylish) format: a file path line, then `  3:5  error  <message>  <rule>` lines,
// then `✖ 4 problems (3 errors, 1 warning)`. Warnings count too: a lint run that fails on
// --max-warnings fails on them. A parsing error has no rule.
export function parseEslint(out) {
  const problems = [];
  let total = null;
  let file = null;
  const row = /^\s+(\d+):\d+\s+(error|warning)\s+(.+?)(?:\s{2,}(\S+))?$/;
  for (const raw of String(out).split('\n')) {
    const l = raw.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
    const s = /^\S+\s+(\d+) problems? \(\d+ errors?, \d+ warnings?\)/.exec(l);
    if (s) { total = Number(s[1]); file = null; continue; }
    const m = row.exec(l);
    if (m && file != null) { problems.push({ file, line: Number(m[1]), rule: m[4] ?? '', message: m[3].trim() }); continue; }
    if (l && !/^\s/.test(l)) file = l;
  }
  return problems.length || total != null ? { problems, total } : null;
}

// mypy: `src/a.py:3: error: <message>  [code]`, with or without a column. Notes are not errors.
export function parseMypy(out) {
  const problems = [];
  let total = null;
  for (const raw of String(out).split('\n')) {
    const l = raw.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
    const m = /^(.+?):(\d+):(?:\d+:)? error: (.*?)(?:\s+\[([a-z0-9-]+)\])?$/.exec(l);
    if (m) { problems.push({ file: m[1], line: Number(m[2]), rule: m[4] ?? '', message: m[3].trim() }); continue; }
    const f = /^Found (\d+) errors? in \d+ files?/.exec(l);
    if (f) total = Number(f[1]);
    if (/^Success: no issues found/.test(l)) total = 0;
  }
  return problems.length || total != null ? { problems, total } : null;
}

const PARSERS = { tsc: parseTsc, eslint: parseEslint, mypy: parseMypy };

// A run's problems, or why they cannot be read. A clean exit is read as no problems when nothing
// parses. A failing run must exit as a check does when it finds errors (1 or 2), must parse, and where
// the tool states a count, the parse must match it. Lines carrying a task runner's prefix
// (`web:typecheck: src/a.ts(3,5): …`) are refused: a runner that stops at its first failing package
// never prints the rest, so a new error there would read as nothing new. Anything else is output this
// file does not understand, and the caller runs the full check.
//   -> { ok: true, tool, problems } | { ok: false, why }
export function readRun({ out, code }) {
  if (code !== 0 && code !== 1 && code !== 2) return { ok: false, why: `it exited ${code}, which is not how a check reports the errors it found` };
  const found = Object.entries(PARSERS).map(([tool, p]) => ({ tool, r: p(out) })).filter((x) => x.r);
  const best = found.sort((a, b) => b.r.problems.length - a.r.problems.length)[0];
  if (!best) return code === 0 ? { ok: true, tool: null, problems: [] } : { ok: false, why: `it exited ${code} and printed nothing read as tsc, ESLint or mypy output` };
  const { problems, total } = best.r;
  if (total != null && total !== problems.length) return { ok: false, why: `${best.tool} reported ${total} problem(s) but ${problems.length} could be read` };
  if (code !== 0 && !problems.length) return { ok: false, why: `it exited ${code} with no problem listed` };
  if (problems.some((p) => /:\s/.test(p.file))) return { ok: false, why: 'its lines carry a task runner\'s prefix, and a runner that stops at its first failing package hides the rest' };
  return { ok: true, tool: best.tool, problems };
}

// ---- record and compare --------------------------------------------------------------------------
// Paths are made relative to the worktree root, and the root inside a message becomes `<root>`, so
// the base worktree and a worker's compare equal.
export function normalise(problems, { root, dir }) {
  const roots = [root];
  try { roots.push(realpathSync(root)); } catch { /* the root as given */ }
  const longest = [...new Set(roots)].sort((a, b) => b.length - a.length);
  return problems.map((p) => {
    const message = longest.reduce((m, r) => m.split(r).join('<root>'), p.message);
    if (!p.file) return { ...p, message };
    const abs = isAbsolute(p.file) ? p.file : resolve(root, dir, p.file);
    const under = roots.map((r) => relative(r, abs)).find((x) => !x.startsWith('..') && !isAbsolute(x));
    return { ...p, file: under ?? abs, message };
  });
}

export const keyOf = (p) => `${p.file}\t${p.rule}\t${p.message}`;
export function counts(problems) {
  const c = {};
  for (const p of problems) c[keyOf(p)] = (c[keyOf(p)] ?? 0) + 1;
  return c;
}

// The problems in `problems` beyond what `recorded` (a counts() map) allows: for each file, rule and
// message, every occurrence past the recorded number is new.
export function newProblems(problems, recorded) {
  const left = { ...recorded };
  const extra = [];
  for (const p of problems) {
    const k = keyOf(p);
    if ((left[k] ?? 0) > 0) left[k] -= 1;
    else extra.push(p);
  }
  return extra;
}

// One command item, in `root`, under its lock. -> { out, code, stopped }
// `timeout` (ms) bounds the whole call, the wait for the lock included; `runFor` (ms) bounds only the
// command, from when it holds the lock (run-for.mjs). Either running out is `stopped`. `reap`, with
// `runFor`, stops whatever the command left running in its process group once it ends, and returns only
// once that group is gone (run-for.mjs DESK_RUN_FOR_REAP).
/** @param {{ bin: string, root: string, dir: string, cmd: string, lock: string, prefix?: string, env?: NodeJS.ProcessEnv, timeout?: number, runFor?: number, reap?: boolean }} item */
export function runItem({ bin, root, dir, cmd, lock, prefix = '', env, timeout, runFor, reap = false }) {
  const full = prefix ? `${prefix} ${cmd}` : cmd;
  const sh = ['sh', '-c', full];
  const argv = runFor == null ? sh : [process.execPath, join(bin, 'run-for.mjs'), String(runFor), '--', ...sh];
  // A command desk starts holds no key (with-lock.sh clears them under DESK_NO_KEYS).
  const r = spawnSync(join(bin, 'with-lock.sh'), [lock, '--cwd', dir, '--', ...argv], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...(env ?? process.env), DESK_NO_KEYS: '1', ...(reap && runFor != null ? { DESK_RUN_FOR_REAP: '1' } : {}) }, timeout });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const late = runFor != null && r.status === RUN_FOR_STOPPED && out.includes(stoppedLine(runFor));
  return { out, code: r.status ?? 1, stopped: r.status == null || late };
}

export const baselineFile = (stateDir) => join(stateDir, 'baseline.json');
export function readBaseline(stateDir) {
  try { return JSON.parse(readFileSync(baselineFile(stateDir), 'utf8')); } catch { return null; }
}

function writeBaseline(stateDir, b) {
  mkdirSync(stateDir, { recursive: true });
  const f = baselineFile(stateDir);
  writeFileSync(`${f}.tmp`, `${JSON.stringify(b, null, 2)}\n`);
  renameSync(`${f}.tmp`, f);
  return b;
}

// Runs every Typecheck and Lint item in the base worktree and writes the baseline. `items` is
// { typecheck: [{dir, cmd}], lint: [...] }; `run({ name, dir, cmd })` runs one and returns { out, code }.
// `lint`, where given, is baselineLint()'s plan: an item it kept the earlier record of runs its related
// lints, merged into that record, or the item in full where one cannot be read.
//   -> the baseline written: { base, sha, at, checks: { typecheck: [entry], lint: [entry] } }, where an
//      entry is { dir, cmd, ok, tool, count, errors, from? } or { dir, cmd, ok: false, why }, `from` the
//      commit whose record a related lint was merged into
export function recordBaseline({ stateDir, root, base, sha, items, run, lint = null }) {
  const checks = {};
  for (const name of Object.keys(CHECKS)) {
    checks[name] = ((name === 'lint' && lint?.items) || (items[name] ?? [])).map((item) => {
      const { dir, cmd } = item;
      const merged = item.was ? relint(item, { root, run }) : null;
      if (merged) return merged;
      const r = readRun(run({ name, dir, cmd }));
      if (!r.ok) return { dir, cmd, ok: false, why: r.why };
      const problems = normalise(r.problems, { root, dir });
      return { dir, cmd, ok: true, tool: r.tool, count: problems.length, errors: counts(problems) };
    });
  }
  return writeBaseline(stateDir, { base, sha, at: new Date().toISOString(), checks });
}

// A Lint item's earlier entry `was` with the errors of each file in `gone` dropped and those its related
// `runs` find added, or null where a run's output cannot be read.
function relint({ dir, cmd, was, from, runs, gone }, { root, run }) {
  const drop = new Set(gone);
  const errors = Object.fromEntries(Object.entries(was.errors).filter(([k]) => !drop.has(k.split('\t')[0])));
  let { tool } = was;
  for (const line of runs) {
    const r = readRun(run({ name: 'lint', dir, cmd: line }));
    if (!r.ok) return null;
    tool ??= r.tool;
    for (const [k, n] of Object.entries(counts(normalise(r.problems, { root, dir })))) errors[k] = (errors[k] ?? 0) + n;
  }
  return { dir, cmd, ok: true, tool, count: Object.values(errors).reduce((a, n) => a + n, 0), errors, from };
}

// Marks the recorded baseline as waiting for its record at `sha`: workers compare with nothing
// (activeBaseline), and the record keeps the errors a later related lint is merged into. Nothing where
// none is recorded.
export function deferBaseline({ stateDir, sha, why }) {
  const b = readBaseline(stateDir);
  if (b) writeBaseline(stateDir, { ...b, deferred: { sha, why } });
}

// One line per check for the pass report: `typecheck 12 error(s)` or why workers run it in full.
export function summary(b) {
  return Object.entries(b.checks).filter(([, es]) => es.length).map(([name, es]) => {
    const bad = es.filter((e) => !e.ok);
    if (bad.length) return `${name} unreadable (${bad.map((e) => `${e.cmd}: ${e.why}`).join('; ')}), so workers run it in full`;
    const from = es.find((e) => e.from)?.from;
    return `${name} ${es.reduce((n, e) => n + e.count, 0)} error(s)${from ? ` (linted again only where files changed since ${from.slice(0, 12)})` : ''}`; // cut-ok: a sha
  }).join(' · ') || 'no Typecheck or Lint command to record';
}

// Compares one fresh run against its recorded entry. -> { pass, lines, full }
//   full: true when the comparison could not be made and the run's own exit decides, as it does today.
export function compareRun({ entry, run, root, dir, cmd }) {
  const head = `${dir === '.' ? '' : `${dir}: `}${cmd}`;
  const fullCheck = (why) => ({
    pass: run.code === 0, full: true,
    lines: [`FULL ${head}: ${why}, so this is the full check (exit ${run.code})`, ...(run.code === 0 ? [] : [run.out.trimEnd()])],
  });
  if (run.code === 0) return { pass: true, full: false, lines: [`PASS ${head}: no errors`] };
  if (!entry) return fullCheck('the baseline has no record of this command');
  if (!entry.ok) return fullCheck(`the base's output could not be read (${entry.why})`);
  const r = readRun(run);
  if (!r.ok) return fullCheck(`this run's output could not be read (${r.why})`);
  const extra = newProblems(normalise(r.problems, { root, dir }), entry.errors);
  if (!extra.length) return { pass: true, full: false, lines: [`PASS ${head}: only the ${r.problems.length} error(s) the base already has`] };
  return {
    pass: false, full: false,
    lines: [`FAIL ${head}: ${extra.length} new error(s) beyond the base's ${entry.count}`,
      ...extra.map((p) => `  ${p.file || '(no file)'}${p.line ? `:${p.line}` : ''}  ${p.rule ? `${p.rule}  ` : ''}${p.message}`)],
  };
}

// What `desk-env baseline lint` runs, from lint-scope.mjs lintRuns' plan `d`: a related run lints its
// changed files and is compared against the errors recorded for every §4 Lint item (`fullItems`) in its
// directory; a full run is a Lint item, compared against its own record.
//   -> [{ dir, cmd, run, label, of }]: `run` the command line, `of` the Lint commands it stands in for, or null
const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
export function lintPlan(d, fullItems = []) {
  return d.runs.map((r) => (r.files.length
    ? { dir: r.dir, cmd: r.cmd, run: `${r.cmd} ${r.files.map(shq).join(' ')}`, label: `${r.cmd} (on ${r.files.length} changed file(s))`, of: fullItems.filter((i) => i.dir === r.dir).map((i) => i.cmd) }
    : { dir: r.dir, cmd: r.cmd, run: r.cmd, label: r.cmd, of: null }));
}

// ---- what desk lints on a batch base ---------------------------------------------------------------
// The changes `range` (git diff's revision arguments) names in worktree `root`, as parseNameStatus gives
// them, or null where git cannot say: a caller then lints in full, never nothing.
export function changesIn(root, ...range) {
  try {
    return parseNameStatus(execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', 'diff', '--name-status', '-M', ...range],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { return null; }
}
// A lint line longer than this runs the item in full: Linux takes at most 128 KiB in one argument.
const LINE_MAX = 100_000;
const tooLong = (line) => Buffer.byteLength(line) > LINE_MAX;

// What the base gate lints: §4 Related lint on the files the batch changed (`changes`, changesIn), as
// lintRuns() picks for a worker, or §4 Lint in full. -> { reason, items: lintPlan()'s }
export function gateLint({ changes, relatedItems = [], fullItems = [] }) {
  const full = (reason) => ({ reason, items: lintPlan({ runs: fullItems.map((i) => ({ ...i, files: [] })) }) });
  if (!relatedItems.length) return full('§4 Related lint is none or unset');
  if (!changes) return full('the files the batch changed could not be read');
  const d = lintRuns(changes, { relatedItems, fullItems });
  const items = lintPlan(d, fullItems);
  return items.some((i) => tooLong(i.run)) ? full('the changed files are too many for one command line') : { reason: d.reason, items };
}

// What the baseline lints: each §4 Lint item in full, or, where `prior` holds a readable record of it on
// the same base, §4 Related lint on the files changed since (`changes`, changesIn), merged into that
// record. An item runs in full where its directory has another Lint item, whose errors a related lint
// cannot tell apart, or where a changed file under it is linted from a directory deeper down.
//   -> { reason, items: [{ dir, cmd, was: entry | null, from, runs: [command lines], gone: [paths] }] },
//      `was` null for an item run in full, `gone` the files whose recorded errors no longer stand
export function baselineLint({ prior, base, changes, relatedItems = [], fullItems = [] }) {
  const whole = (i) => ({ dir: i.dir, cmd: i.cmd, was: null });
  const full = (reason) => ({ reason, items: fullItems.map(whole) });
  if (!relatedItems.length) return full('§4 Related lint is none or unset');
  if (prior?.base !== base) return full(`no earlier record of ${base}`);
  if (!changes) return full('the files changed since the last record could not be read');
  const d = lintRuns(changes, { relatedItems, fullItems });
  if (d.scope === 'full') return full(d.reason);
  const near = d.files.map((f) => ({ f, dir: nearestDir([...relatedItems, ...fullItems], f)?.dir }));
  const left = changes.flatMap((c) => (c.status === 'D' ? [c.path] : c.status === 'R' ? [c.from] : []));
  const items = fullItems.map((i) => {
    const was = (prior.checks?.lint ?? []).find((e) => e.dir === i.dir && e.cmd === i.cmd && e.ok);
    const mine = d.runs.filter((r) => r.dir === i.dir);
    const runs = lintPlan({ runs: mine }).map((r) => r.run);
    const deeper = near.some((n) => n.dir !== i.dir && nearestDir([i], n.f));
    if (!was || deeper || fullItems.filter((x) => x.dir === i.dir).length > 1 || mine.some((r) => !r.files.length) || runs.some(tooLong)) return whole(i);
    return { ...whole(i), was, from: prior.sha, runs, gone: [...left, ...mine.flatMap((r) => r.files.map((f) => join(i.dir, f)))] };
  });
  return { reason: d.reason, items };
}
// Whether a baselineLint() plan runs any lint at all.
export const lintsAny = (plan) => plan.items.some((i) => !i.was || i.runs.length > 0);

// The recorded entry an item of lintPlan() compares against: its own, or for a related run every Lint
// item of its directory with their errors summed. Undefined where one is missing, and an unreadable one
// where any is, so the caller runs the full check.
export function entryFor(entries = [], item) {
  if (!item.of) return entries.find((e) => e.dir === item.dir && e.cmd === item.cmd);
  const es = entries.filter((e) => e.dir === item.dir && item.of.includes(e.cmd));
  if (!item.of.length || es.length < item.of.length) return undefined;
  const bad = es.find((e) => !e.ok);
  if (bad) return bad;
  const errors = {};
  for (const e of es) for (const [k, n] of Object.entries(e.errors)) errors[k] = (errors[k] ?? 0) + n;
  return { dir: item.dir, cmd: item.of.join(' + '), ok: true, tool: es[0].tool, count: es.reduce((n, e) => n + e.count, 0), errors };
}

// Whether a worker's check compares, and against what. -> { on: true, b } | { on: false, why }
export function activeBaseline({ setting, base, stateDir }) {
  if (!/^on$/i.test(String(setting ?? '').trim())) return { on: false, why: `config §4 Baseline checks is ${setting ? `"${setting}"` : 'unset'}, not on` };
  if (!base) return { on: false, why: 'this batch has no base' };
  const b = readBaseline(stateDir);
  if (!b) return { on: false, why: 'no baseline has been recorded yet' };
  if (b.base !== base) return { on: false, why: `the baseline was recorded on ${b.base}, not ${base}` };
  if (b.deferred) return { on: false, why: `${base} has moved to ${b.deferred.sha.slice(0, 12)}, and its record there waits for memory` }; // cut-ok: a sha
  return { on: true, b };
}
