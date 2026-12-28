#!/usr/bin/env node
// What each attempt of a rerun check failed on, and whether a second rerun of it would only repeat it.
//
// rerun.sh, which both the merge driver and the pass rerun through, leaves a rerun-watch-<n>-<sha>-<epoch>
// file for each rerun GitHub accepted. Once that rerun has finished, the driver (`record`) or the pass
// (recordReruns) reads the run's attempts from GitHub into rerun-attempts.jsonl beside it, one line each,
// and removes the file. Before a second rerun, `weigh` compares every finished attempt of each check it
// would cover: where each failed with the same error lines every time, the rerun can be skipped. Config
// §3b "Skip a second rerun that would repeat" says what happens then: `report` reruns as before, and the
// attempt that follows is recorded beside the rule's answer; `on` starts none and lists the checks in
// rerun-skips-<n>-<sha>, which fix-tries.mjs fixCall and desk-q read as no rerun left; `off` weighs
// nothing. A skip is never a line in reruns-<n>-<sha> or reruns-ok-<n>-<sha>, so no count of reruns has it.
//
//   node second-rerun.mjs weigh <driver state dir> <owner/repo> <n> <sha>   with the red checks on stdin, one
//                                     a line: its name, a tab and its run id. Exit 0 skipped, 3 it would be
//                                     at `on`, 1 rerun (also on any failure to read or record), with why
//   node second-rerun.mjs record <driver state dir> <owner/repo> <n>        PR n's finished reruns
//   node second-rerun.mjs report      this repo's skips, wrong skips and unknown results
import {
  appendFileSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { timedOut } from './base-red.mjs';
import { allBatches } from './batches.mjs';
import { cutText } from './cut-text.mjs';
import { DAY_MS } from './day-keys.mjs';
import { configValue, configValues, repoSlug, stateDir } from './desk-env.mjs';
import { LOG_ERRORS_MAX, NO_FAILURE_MARKERS, errorLinesIn, normaliseLine } from './evidence.mjs';
import { repeatStopMode, reportsOnly } from './fix-tries.mjs';
import { ANNOTATION_CAP, failureNotes, gh, jobAnnotations, loadFlaky, runnerFault, stepFailed } from './gate.mjs';
import { isMain } from './is-main.mjs';
import { jsonlRows } from './jsonl-rows.mjs';

const ROW = 'second-rerun-skip';
const LABEL = 'Skip a second rerun that would repeat';
const LOG = 'rerun-attempts.jsonl';
const WATCH = /^rerun-watch-(\d+)-([0-9a-f]{40})-(\d+)$/;
// A rerun GitHub still shows nothing finished for after this long is given up: its result stays unknown.
const WATCH_MS = 7 * DAY_MS;
const LINE_CHARS = 300;

const readLines = (file) => { try { return readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const readLog = (dir) => jsonlRows(join(dir, LOG));
const append = (dir, entry) => appendFileSync(join(dir, LOG), `${JSON.stringify(entry)}\n`);

// ---- reading a run's attempts ------------------------------------------------------------------------
const JOBS_JQ = '.jobs[] | {id, name, attempt: .run_attempt, status, conclusion, started: .started_at, steps: [.steps[]? | {name, status, conclusion, started: .started_at, completed: .completed_at}]}';
// An annotation as one line, led by the test or file it names, so one message from two tests reads as two.
const placed = (x) => cutText([...[x.path, x.title].filter((p) => p && p !== '.github' && !x.message.includes(p)), x.message].join(': '), LINE_CHARS);

// The part of a job's log its failed steps wrote, by the second. gh names each line's step only for a run's
// latest attempt, and gives an earlier attempt's log whole, so the steps' times cut both alike.
function failedPart(log, steps) {
  const second = (s) => /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.exec(s ?? '')?.[0];
  const failed = steps.filter(stepFailed).map((s) => [second(s.started), second(s.completed)]);
  return log.split('\n').filter((l) => {
    const at = second(l);
    return at && failed.some(([from, to]) => at >= from && at <= to);
  }).join('\n');
}

// Why a red job failed: { lines, more, stopped }. `lines` are its annotations, else what its failed steps' log
// names, null where neither could be read; `more` says there may be others, past the ANNOTATION_CAP GitHub
// keeps of a step's (its exit-code line among them) or those errorLinesIn keeps of a log;
// `stopped` says the runner or a time limit ended it. The log is asked for by attempt: without one gh gives
// the latest attempt's, whichever attempt the job is of.
function failureOf(run, repo, runId, job) {
  const notes = jobAnnotations(repo, job.id, run);
  if (!Array.isArray(notes)) return { lines: null };
  const stopped = runnerFault(notes, job) ?? (timedOut({ jobs: [job] }, () => notes).length ? 'it timed out' : null);
  let lines = failureNotes(notes).map(placed), more = notes.filter((x) => x?.annotation_level === 'failure').length >= ANNOTATION_CAP;
  if (!lines.length) {
    try {
      const log = run(['run', 'view', String(runId), '--repo', repo, '--attempt', String(job.attempt), '--job', String(job.id), '--log']);
      lines = errorLinesIn(failedPart(log, job.steps)).map((l) => cutText(l, LINE_CHARS));
      more = lines.length >= LOG_ERRORS_MAX;
    } catch { lines = []; }
  }
  return { lines: lines.length && !lines.includes(NO_FAILURE_MARKERS) ? lines : null, ...(more ? { more } : {}), ...(stopped ? { stopped } : {}) };
}

// Records each finished attempt of `names` in run `runId` not in the log yet. A job GitHub carried into a
// later attempt without running it keeps its start time, and is no attempt of its own. -> Map name -> its
// recorded attempts, in order. Throws where the run's jobs cannot be read.
function recordRun({ dir, repo, pr, head, runId, names, run }) {
  const log = readLog(dir).filter((e) => e.pr === pr && e.head === head);
  const jobs = run(['api', `repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`, '--paginate', '--jq', JOBS_JQ])
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return new Map(names.map((name) => {
    const own = jobs.filter((j) => j.name === name).sort((a, b) => a.attempt - b.attempt);
    const ran = own.filter((j, i) => !own.slice(0, i).some((x) => x.attempt < j.attempt && x.started === j.started));
    const out = [];
    for (const attempt of new Set(ran.map((j) => j.attempt))) {
      const here = ran.filter((j) => j.attempt === attempt);
      if (here.some((j) => j.status !== 'completed')) continue;
      const kept = log.find((e) => e.event === 'attempt' && e.check === name && e.run === String(runId) && e.attempt === attempt);
      if (kept) { out.push(kept); continue; }
      const job = here.find((j) => j.conclusion !== 'success') ?? here[0];
      // Two jobs of one name in an attempt cannot be told apart, so their lines are not compared.
      const why = job.conclusion !== 'failure' ? {} : here.length > 1 ? { lines: null } : failureOf(run, repo, runId, job);
      const answer = log.findLast((e) => e.event === 'weighed' && e.checks?.[name]?.run === String(runId) && e.checks[name].attempt < attempt)?.answer;
      const entry = { at: new Date().toISOString(), event: 'attempt', pr, head, check: name, run: String(runId), attempt, started: job.started, result: job.conclusion, ...why, ...(answer ? { rule: answer } : {}) };
      append(dir, entry);
      out.push(entry);
    }
    return [name, out];
  }));
}

// Records what the accepted reruns watched in `dir` came to, for PR `pr` or every PR, and stops watching
// each once every check it covered has finished an attempt begun since the rerun was asked for (the epoch in
// the file's name), whatever its number: a run can be rerun outside rerun.sh too. `run(args)` is gh's
// output, or a throw. A run that cannot be read now is left for the next call.
export function recordReruns(dir, repo, { pr = null, run = gh, now = Date.now() } = {}) {
  let files = [];
  try { files = readdirSync(dir); } catch { return; }
  for (const f of files) {
    const m = WATCH.exec(f);
    if (!m || (pr != null && Number(m[1]) !== pr)) continue;
    const rows = readLines(join(dir, f)).map((l) => { const [runId, ...name] = l.split('\t'); return { runId, name: name.join('\t') }; });
    const asked = Number(m[3]) * 1000;
    let left = false;
    for (const runId of new Set(rows.map((r) => r.runId))) {
      const here = rows.filter((r) => r.runId === runId);
      try {
        const got = recordRun({ dir, repo, pr: Number(m[1]), head: m[2], runId, names: [...new Set(here.map((r) => r.name))], run });
        if (here.some((r) => !got.get(r.name).some((a) => Date.parse(a.started) >= asked))) left = true;
      } catch { left = true; }
    }
    if (!left || now - asked > WATCH_MS) rmSync(join(dir, f), { force: true });
  }
}

// ---- the rule ----------------------------------------------------------------------------------------
// The lines of one failure, whatever their order and however long each test took.
const keyOf = (lines) => JSON.stringify([...new Set(lines.map((l) => normaliseLine(l).replace(/\(\d+(?:\.\d+)?m?s\)/g, '(<time>)')))].sort());

// Whether a second rerun of `names` would only repeat what their attempts show. attempts: Map name -> its
// finished attempts (recordRun); flaky: the checks §4 Known flaky checks names. A check whose lines only
// report another job's result says nothing of its own, so it follows a check of its run that does. A name
// given twice is a check red in two runs, which one name's attempts cannot tell apart.
// -> { skip, why }, `why` naming the check that keeps the rerun.
export function secondRerun(names, attempts, flaky = []) {
  const go = (why) => ({ skip: false, why });
  if (!names.length) return go('no check to compare');
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return go(`"${twice}" is red in more than one run`);
  const own = new Set(), reports = [];
  for (const name of names) {
    const got = attempts.get(name) ?? [];
    if (flaky.includes(name)) return go(`"${name}" is a known flaky check`);
    if (got.length < 2) return go(`"${name}" has ${got.length === 1 ? 'one finished attempt' : 'no finished attempt'} to compare`);
    for (const a of got) {
      if (a.result !== 'failure') return go(`"${name}" ended ${a.result} on attempt ${a.attempt}`);
      if (a.stopped) return go(`"${name}" was not failed by its code on attempt ${a.attempt}: ${a.stopped}`);
      if (!a.lines?.length) return go(`"${name}" gave no error line that could be read on attempt ${a.attempt}`);
      if (a.more) return go(`"${name}" may name more errors than were read on attempt ${a.attempt}`);
      if (keyOf(a.lines) !== keyOf(got[0].lines)) return go(`"${name}" failed differently on attempt ${a.attempt}`);
    }
    if (got[0].lines.every(reportsOnly)) reports.push({ name, run: got[0].run });
    else own.add(got[0].run);
  }
  const alone = reports.find((r) => !own.has(r.run));
  if (alone) return go(`"${alone.name}" only reports another job's result`);
  return { skip: true, why: names.map((n) => `"${n}" failed the same way in all ${attempts.get(n).length} attempts ("${attempts.get(n)[0].lines[0]}")`).join(', ') };
}

// -> the exit code: 0 skipped, 3 it would be at `on`, 1 rerun.
function weigh([dir, repo, n, head]) {
  const pr = Number(n);
  const rows = [...new Set(readFileSync(0, 'utf8').split('\n').filter(Boolean))].map((l) => { const [name, runId] = l.split('\t'); return { name, runId }; });
  const names = rows.map((r) => r.name);
  const attempts = new Map();
  for (const runId of new Set(rows.map((r) => r.runId).filter(Boolean))) {
    for (const [k, v] of recordRun({ dir, repo, pr, head, runId, names: rows.filter((r) => r.runId === runId).map((r) => r.name), run: gh })) attempts.set(k, v);
  }
  const mode = repeatStopMode(configValue(ROW));
  if (mode === 'off') return 1;
  const { skip, why } = secondRerun(names, attempts, loadFlaky({ configValues }).map((f) => f.name));
  const checks = Object.fromEntries([...attempts].filter(([, v]) => v.length).map(([k, v]) => [k, { run: v[0].run, attempt: v.at(-1).attempt }]));
  const entry = { event: 'weighed', pr, head, answer: skip ? 'skip' : 'rerun', mode, why, checks };
  // A rerun waiting on a preview build is weighed again each loop; the same answer is recorded once.
  const same = (e) => JSON.stringify({ ...e, at: undefined }) === JSON.stringify(entry);
  if (!readLog(dir).some(same)) append(dir, { at: new Date().toISOString(), ...entry });
  if (skip && mode === 'on') appendFileSync(join(dir, `rerun-skips-${n}-${head}`), `${names.join('\n')}\n`);
  console.log(why);
  return !skip ? 1 : mode === 'on' ? 0 : 3;
}

// ---- the report --------------------------------------------------------------------------------------
// Each head the rule said skip at, by what the attempts after it came to: `wrong` where a check it covered
// went green, `right` where every one failed again, else `unknown` (no rerun followed, or its result could
// not be read). `events` is one log's.
export function skipResults(events) {
  const skips = new Map();
  for (const e of events) if (e.event === 'weighed' && e.answer === 'skip') skips.set(`${e.pr}@${e.head}`, skips.get(`${e.pr}@${e.head}`) ?? e);
  return [...skips.values()].map((e) => {
    const after = Object.entries(e.checks).map(([name, c]) => ({ name, results: events.filter((a) => a.event === 'attempt' && a.head === e.head && a.pr === e.pr && a.check === name && a.run === c.run && a.attempt > c.attempt) }));
    const green = after.filter((x) => x.results.some((a) => a.result === 'success')).map((x) => x.name);
    const red = after.every((x) => x.results.some((a) => a.result === 'failure'));
    return { pr: e.pr, head: e.head, mode: e.mode, result: green.length ? 'wrong' : red ? 'right' : 'unknown', green };
  });
}

export function reportLines(skips, mode) {
  const of = (r) => skips.filter((s) => s.result === r);
  const wrong = of('wrong'), known = wrong.length + of('right').length, held = skips.filter((s) => s.mode === 'on').length;
  return [
    `Second reruns the rule says to skip (config §3b "${LABEL}" is ${mode})`,
    `skips: ${skips.length}${held ? ` (${held} made with the row on, so no second rerun was started)` : ''}`,
    `wrong skips: ${wrong.length}${known ? ` of ${known} with a result (${Math.round((100 * wrong.length) / known)}%)` : ''}`,
    `unknown results: ${of('unknown').length}`,
    ...wrong.map((s) => `  wrong: #${s.pr} at ${s.head.slice(0, 9)}, ${s.green.map((g) => `"${g}"`).join(', ')} went green when rerun`),
  ];
}

// A batch's driver keeps its records in its state folder, one for a further base under bases/<branch>.
function driverDirs(state) {
  const root = join(state, 'merge-driver');
  let bases = [];
  try { bases = readdirSync(join(root, 'bases')).map((b) => join(root, 'bases', b)); } catch { /* none */ }
  return [root, ...bases];
}

export const SUBCOMMANDS = {
  weigh,
  record([dir, repo, n]) { recordReruns(dir, repo, { pr: Number(n) }); return 0; },
  report() {
    const dirs = new Set([stateDir(), ...allBatches(repoSlug()).map((b) => b.state)].flatMap(driverDirs));
    for (const l of reportLines([...dirs].flatMap((d) => skipResults(readLog(d))), repeatStopMode(configValue(ROW)))) console.log(l);
    return 0;
  },
};

if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || args.length !== { weigh: 4, record: 3, report: 0 }[cmd]) {
    console.error('usage: second-rerun.mjs weigh <driver state dir> <owner/repo> <n> <sha>  (red checks on stdin) | record <driver state dir> <owner/repo> <n> | report');
    process.exit(2);
  }
  try { process.exitCode = SUBCOMMANDS[cmd](args); } catch (e) { console.error(`second-rerun.mjs: ${e?.message ?? e}`); process.exitCode = 1; }
}
