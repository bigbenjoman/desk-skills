// §4 Evidence workflow: the repo's own workflow that takes a PR's screenshots and writes them into its
// body, in place of the `_drag <file>_` cells a worker leaves when it cannot take them itself. Where no
// such workflow fills them, cells whose file was never taken go to a capture worker (missingShots). The pass
// starts it for a draft PR whose body still has those cells and carries a fenced ```evidence block
// (undraft.mjs evidenceCall decides when), as `gh workflow run <file> --ref <default branch> -f pr=<n>`:
// the workflow runs the default branch's code and reads the PR number alone, so a worker's branch can
// change neither. Once per PR head:
//
//   <dir>/<n>-<head>.json   { workflow, runId, url, at, cells }, written as it is started
//   <dir>/fixes.json        the repo-level fixes started for runs that failed (readFixes)
//
// The run is read back by its id (gh workflow run prints the run's URL). A run whose id was not
// printed is read as done once DISPATCH_GRACE_MS has passed, so its cells go on from then as any left
// by a finished run do (undraft.mjs undraftCall).
import { clipText } from './cut-text.mjs';
import {
  CODE_SPAN as SPAN,
  SCREENSHOT_FILE,
  configValue,
  configValues,
  expandHome,
  ghRepo,
  permission,
  stateDir,
} from './desk-env.mjs';
import { failureLines } from './gate.mjs';
import {
  isPrNumber,
  ownOpenPrRefusal,
  readPrView,
} from './own-pr.mjs';
import { evidenceHold } from './preview-db.mjs';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DISPATCH_GRACE_MS = 30 * 60 * 1000;

const file = (dir, n, head) => join(dir, `${n}-${head}.json`);
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

// The §4 Evidence workflow row's items (desk-env configValues) as { workflow } or { errors }, or null
// when it is unset or `none`. One item: the workflow's file name.
export function parseEvidenceRow(items) {
  if (!items || !items.length) return null;
  if (items.length === 1 && /^none$/i.test(items[0].trim())) return null;
  const errors = [];
  if (items.length > 1) errors.push(`${items.length} items, want one`);
  const wf = items[0].trim();
  if (!/^[\w.-]+\.ya?ml$/.test(wf)) errors.push(`\`${wf}\` is not a workflow file name`);
  return errors.length ? { errors } : { workflow: wf };
}

// A body the evidence workflow can fill: `_drag <file>_` cells left, and a fenced ```evidence block
// saying what to shoot.
// A cell is never inside a code span or a fenced block: a body that writes `_drag <file>_` there is
// describing the cell, not leaving one (DS-381). A span stays on its line and closes only on a run of
// its own length; a backtick run with no partner is left as text, so it cannot hide the cells below it.
const FENCED = /^[ \t]*(```|~~~)[^]*?^[ \t]*\1[^\n]*$/gm;
const outsideCode = (body) => String(body ?? '').replace(FENCED, '').replace(SPAN, '');
export const dragCells = (body) => (outsideCode(body).match(/_drag \S+_/g) ?? []).length;
// The body with each cell whose file `fills` ({ [file]: text }) has a value replaced by that text, and
// every other cell, and anything in code, left as it is.
export function swapCells(body, fills) {
  const kept = [];
  const hide = (m) => { kept.push(m); return `\u0000${kept.length - 1}\u0000`; };
  const swapped = String(body ?? '').replace(FENCED, hide).replace(SPAN, hide)
    .replace(/_drag (\S+)_/g, (cell, f) => (Object.hasOwn(fills, f) ? fills[f] : cell));
  return swapped.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}
export const hasEvidenceBlock = (body) => /^\s*```evidence\b/m.test(String(body ?? ''));
// The files a body's `_drag <file>_` cells name, once each, in the order they first appear.
export const dragFiles = (body) => [...new Set([...outsideCode(body).matchAll(/_drag (\S+)_/g)].map((m) => m[1]))];
// The files a body's cells name that `shots` (the file names in the ticket's screenshot directory)
// does not hold: screenshots nobody took, which a capture try (fix-tries.mjs captureTry) takes.
export const missingShots = (body, shots) => dragFiles(body).filter((f) => !(shots ?? []).includes(f));
// The screenshots in `dir` that are one half of a before-<view>/after-<view> pair whose two files are
// byte for byte the same (desk-pr screenshots.md names them so). [] where a file cannot be read.
export function samePairs(dir, shots) {
  const out = [];
  for (const f of shots) {
    const m = /^before-(.+)$/i.exec(f);
    const pair = m && shots.find((g) => g.toLowerCase() === `after-${m[1]}`.toLowerCase());
    if (!pair) continue;
    try { if (readFileSync(join(dir, f)).equals(readFileSync(join(dir, pair)))) out.push(f, pair); } catch { /* read as changed */ }
  }
  return out;
}
// A ticket's screenshot directory: the one its worker was briefed with, or the one a handed-off session
// printed (images_dir). The pass also uploads from it where no round's log names one.
export const ticketShotDir = (t, stateDir) => expandHome(t.images_dir ?? join(stateDir, 'images', t.key));
// The screenshot files that directory holds.
export const ticketShots = (t, stateDir) => {
  try { return readdirSync(ticketShotDir(t, stateDir)).filter((f) => SCREENSHOT_FILE.test(f)); } catch { return []; }
};
// The run id in gh workflow run's output (it prints the run's URL), or null.
export function runIdFrom(out) {
  const m = String(out ?? '').match(/\/actions\/runs\/(\d+)/);
  return m ? m[1] : null;
}

// `cells`: the `_drag <file>_` cells left when it was started, so a run that filled none is told apart.
export function recordDispatch(dir, n, head, { workflow, out, cells = null, at = new Date().toISOString() }) {
  mkdirSync(dir, { recursive: true });
  const runId = runIdFrom(out);
  const url = runId ? String(out).match(/https:\S+\/actions\/runs\/\d+/)?.[0] ?? null : null;
  const rec = { workflow, runId, url, at, cells };
  writeFileSync(file(dir, n, head), `${JSON.stringify(rec)}\n`);
  return rec;
}

// The run started for PR n at head, or null when none was: { state: 'running' | 'done', conclusion,
// url, workflow, runId, cells }. view(runId) reads the run ({ status, conclusion } from gh run view, or
// null when it cannot be read, which reads as still running).
export function evidenceRecord(dir, n, head, view, now = Date.now()) {
  if (!head) return null;
  const rec = readJson(file(dir, n, head));
  if (!rec) return null;
  const base = { workflow: rec.workflow, url: rec.url ?? null, runId: rec.runId ?? null, cells: rec.cells ?? null, at: rec.at ?? null };
  if (!rec.runId) {
    const done = now - Date.parse(rec.at) >= DISPATCH_GRACE_MS;
    return { ...base, state: done ? 'done' : 'running', conclusion: done ? 'unknown (its run id was not printed)' : null };
  }
  const r = view?.(rec.runId) ?? null;
  if (!r || r.status !== 'completed') return { ...base, state: 'running', conclusion: null };
  return { ...base, state: 'done', conclusion: r.conclusion ?? 'unknown' };
}

// ---- a run that failed ---------------------------------------------------------------------------
// A finished run that failed, or that filled none of the cells it was started for, is broken for a
// reason in the repo or its CI (an expired bypass, a preview it cannot reach), not cells it could not
// reach: a worker fixes it for the repo, once for every PR it fails the same way. Its run is read back
// by id, so one with no id is the person's as before.
export const runFailed = (rec, left) => !!rec?.runId && rec.state === 'done'
  && (rec.conclusion === 'failure' || (rec.conclusion === 'success' && rec.cells != null && left >= rec.cells));

// The first error line of `gh run view <id> --log-failed` (each line `<job>\t<step>\t<time> <text>`),
// or null when it has none. The echoed step script is skipped (unechoed).
// gh prints a colour code's escape byte as the two characters `^[`, so either is one. A step's first
// line opens with a byte-order mark before its time.
const ANSI = /(?:\x1b|\^\[)\[[0-9;]*[A-Za-z]/g;
const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s*/;
// The runner's command colour, which it prints each line of the step's script in.
const COMMAND = /^(?:\x1b|\^\[)\[36;1m/;
const ERROR = /\b(?:error|errors|fatal|failed|failure|exception)\b/i;
// Each line's text, with `echo` where the runner printed it in its command colour.
const logEntries = (log) => String(log ?? '').split(/\r?\n/).map((l) => {
  const raw = l.split('\t').pop().replace(/^﻿/, '').replace(STAMP, '');
  return { text: raw.replace(ANSI, '').trim(), echo: COMMAND.test(raw) };
});
export function firstErrorLine(log) {
  const line = unechoed(logEntries(log)).find((l) => ERROR.test(l));
  return line ? line.replace(/^##\[error\]\s*/, '').trim() || null : null;
}

// The lines of a failed job's log that name a cause (a typed error such as `ReferenceError: x`, an
// errno such as ENOENT, `error TS2304`, a failed test), at most LOG_ERRORS_MAX of them, each once. A
// job's closing exit-code line and a summary counting no failures name none.
const LOG_ERRORS_MAX = 5;
const NAMES_CAUSE = /\b[A-Za-z]*(?:Error|Exception)\b|\b(?:ENOENT|EACCES|EPERM|EEXIST|ECONNREFUSED|ETIMEDOUT|EADDRINUSE)\b|\bFAIL\b/;
const NO_CAUSE = /\bcontinue-on-error\b|\b0 (?:errors?|failed|failures?)\b/i;
// A line saying a read from GitHub's API failed rather than what the job checks: a truncated or
// unparsable JSON body (Node's, jq's and Python's wording), a 5xx, a gh or Octokit HTTP error, a dropped
// connection. Text from a line's first double quote to its last is left out first: a title check quotes
// the title it rejects, and a title such as "Fix HTTP 502 on upload" (or one holding quotes of its own)
// is the PR's state, not a read that failed.
const READ_ERROR = /\bunexpected end of JSON input\b|\bin JSON at position \d|\bis not valid JSON\b|\bUnfinished JSON term\b|\bJSONDecodeError\b|\bHTTP 5\d\d\b|\b5\d\d (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b|\bgh: .*\(HTTP \d{3}\)|\bHttpError\b|\bECONNRESET\b|\bsocket hang up\b|\bfetch failed\b/i;
export const readError = (line) => READ_ERROR.test(String(line ?? '').replace(/".*"|“.*”/g, '""'));
// A line pointing into the repo (a path with a folder in it) comes first, so a runner's heading lines
// cannot crowd out the line naming the file that failed. GitHub's echo of the step script is left out
// (unechoed).
export function errorLinesIn(log) {
  const entries = unechoed(logEntries(log));
  if (isPlaywright(entries)) return playwrightLines(entries);
  const lines = failureLines(entries.map((l) => ({ annotation_level: 'failure', message: l.replace(/^##\[error\]\s*/, '').trim() })));
  const named = [...new Set(lines.filter(namesError))];
  const inRepo = (l) => (l.match(PATH_TOKEN) ?? []).some((m) => m.includes('/') && isPath(m));
  return [...named.filter(inRepo), ...named.filter((l) => !inRepo(l))].slice(0, LOG_ERRORS_MAX); // cut-ok: a list
}
const namesError = (l) => (NAMES_CAUSE.test(l) || ERROR.test(l) || readError(l)) && !NO_CAUSE.test(l);
// Playwright's reporter output: a test's mark line (`✘  3 [chromium] › a.spec.ts:20:7 › title (12s)`, ✓
// passed, - skipped), a numbered failure heading (`1) [chromium] › a.spec.ts:20:7 › title ───`) and its
// `N failed` / `N passed` / `N skipped` summary. Its titles can hold any word, so only these markers say
// which tests failed.
const PW_PLACE = String.raw`(?:\[[^\]]+\]\s+›\s+)?\S+:\d+(?::\d+)?\s+›`;
const PW_MARK = new RegExp(String.raw`^([✘✓✔×-])\s+\d+\s+${PW_PLACE}`);
const PW_HEADING = new RegExp(String.raw`^\d+\)\s+${PW_PLACE}`);
const PW_SUMMARY = /^\d+ (?:failed|passed|skipped|flaky|interrupted|did not run)\b(?: \([\d.]+m?s\))?$/;
const PW_FAILED = /^[✘×]/;
const PW_ERROR = /^[A-Za-z]*Error\b/;
export const NO_FAILURE_MARKERS = 'no failure markers (✘, a numbered failure heading) in this end-to-end log: the lines above are its end';
const isPlaywright = (lines) => lines.some((l) => PW_MARK.test(l) || PW_HEADING.test(l))
  || (lines.some((l) => PW_SUMMARY.test(l)) && lines.some((l) => l.includes(' › ')));
// Each failure heading with the first Error line under it, then the failed-test marks; with none, the
// log's last lines and a line saying so.
function playwrightLines(lines) {
  const headed = [], marks = [];
  let under = false;
  for (const l of lines) {
    if (PW_HEADING.test(l)) { headed.push(l.replace(/\s*─+\s*$/, '')); under = true; }
    else if (PW_MARK.test(l)) { if (PW_FAILED.test(l)) marks.push(l); under = false; }
    else if (PW_SUMMARY.test(l)) under = false;
    else if (under && PW_ERROR.test(l)) { headed.push(l); under = false; }
  }
  const found = [...new Set([...headed, ...marks])];
  if (found.length) return found.slice(0, LOG_ERRORS_MAX); // cut-ok: a list
  const tail = lines.map((l) => l.replace(/^##\[error\]\s*/, '').trim())
    .filter((l) => l && !PW_MARK.test(l) && !/^##\[(?:group|endgroup)\]/.test(l) && !/^Process completed with exit code \d+\.?$/.test(l));
  return [...tail.slice(-(LOG_ERRORS_MAX - 1)), NO_FAILURE_MARKERS];
}
// A log's lines (logEntries) less each `##[group]Run` block and each line in the runner's command colour:
// GitHub echoing the step's script, the same on every job and every PR.
const unechoed = (entries) => {
  let echo = false;
  return entries.filter(({ text: l, echo: script }) => {
    if (/^##\[group\]Run\b/.test(l)) echo = true;
    else if (echo && /^##\[endgroup\]/.test(l)) { echo = false; return false; }
    return !echo && !script;
  }).map((e) => e.text);
};

// Every path a failed job's log names, each once, for the relatedness check (fix-tries.mjs namesChanged):
// a token holding a `/`, or ending in a `.<ext>`, with a letter in it, less a leading `./` and trailing
// dots or slashes, and less a GitHub Actions runner's workspace folder (WORKSPACE), so an absolute path
// reads as the repo names it. Read across the whole log, not the LOG_ERRORS_MAX lines errorLinesIn keeps: a test
// runner prints its own heading lines before the failing file. With `failing`, only from the lines that
// name an error. The echoed step script is skipped (unechoed). At most LOG_PATHS_MAX, the ones on error
// lines first.
const LOG_PATHS_MAX = 1000;
const PATH_TOKEN = /[A-Za-z0-9_.@~+\/-]+/g;
const isPath = (s) => /[A-Za-z]/.test(s) && (s.includes('/') || /\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(s));
// $GITHUB_WORKSPACE, `<work folder>/<repo>/<repo>/`: a hosted runner's on Linux and macOS, a job
// container's, and a self-hosted runner's `_work` folder.
const WORKSPACE = /^\/(?:(?:home|Users)\/runner\/work|__w|\S*\/_work)\/[^/]+\/[^/]+\//;
export function pathsIn(log, { failing = false } = {}) {
  const first = [], rest = [];
  for (const l of unechoed(logEntries(log))) {
    const line = l.replace(/^##\[error\]\s*/, '');
    const err = namesError(line);
    if (failing && !err) continue;
    for (const m of line.match(PATH_TOKEN) ?? []) {
      const p = m.replace(WORKSPACE, '').replace(/^(?:\.\/)+/, '').replace(/[./]+$/, '');
      if (isPath(p)) (err ? first : rest).push(p);
    }
  }
  return [...new Set([...first, ...rest])].slice(0, LOG_PATHS_MAX); // cut-ok: a list
}

// The line with what differs between two runs of one failure taken out: timestamps, SHAs, run ids and
// other long numbers, and PR numbers.
export const normaliseLine = (line) => String(line ?? '')
  .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, '<time>')
  .replace(/\b[0-9a-f]{7,40}\b/gi, (m) => (/\d/.test(m) && /[a-f]/i.test(m) ? '<sha>' : m))
  .replace(/#\d+\b/g, '#<n>')
  .replace(/\b\d{4,}\b/g, '<n>')
  .replace(/\s+/g, ' ')
  .trim();

// What groups the same failure across PRs: the workflow file and its first error line, normalised.
export const NO_ERROR_LINE = 'no error line in its failed log';
export const failureKey = (workflow, line) => `${workflow}: ${line ? normaliseLine(line) : NO_ERROR_LINE}`;

// The repo-level fixes started for failed runs, keyed by failureKey: { [key]: { workflow, line, run,
// url, fix, at, done_at, prs: { [n]: { ticket, head, rerun } } } }. `fix` is the ticket that fixes it,
// `done_at` when it was first read as done; a PR's `rerun` is the head its run was started again at
// once the fix was done.
const fixesFile = (dir) => join(dir, 'fixes.json');
export const readFixes = (dir) => readJson(fixesFile(dir)) ?? {};
export function writeFixes(dir, fixes) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(fixesFile(dir), `${JSON.stringify(fixes, null, 2)}\n`);
}

// What each failed run's PR does, given the fixes started so far. failures: [{ n, ticket, head, key,
// workflow, line, run, url, at }] (`at`: when its run was started). fixState(fix) -> 'open' (its ticket
// is not done), 'done' (it is, and what it changed is on the default branch) or 'gone' (it failed).
// Returns { file: [{ key, workflow, line, run, url, prs: [failure] }], prs: [{ ...failure, call, fix }] }:
//   file    no fix is started for this failure, or its fix was done before this run started (the
//           failure came back): one is filed for every PR it fails
//   wait    its fix is not done yet: the PR waits on it
//   rerun   its fix is done and its run, started before that, has not been started again at this head
//   person  its run failed the same way when it was started again after the fix, or the fix failed
export function evidenceFixPlan(failures, fixes, fixState) {
  const file = new Map();
  const prs = [];
  const fileIt = (f) => {
    if (!file.has(f.key)) file.set(f.key, { key: f.key, workflow: f.workflow, line: f.line, run: f.run, url: f.url, prs: [] });
    file.get(f.key).prs.push(f);
    prs.push({ ...f, call: 'file', fix: null });
  };
  // A failure is back once any of its runs started after its fix was done: decided for the key before
  // any PR is, so none is started again under the fix that did not hold.
  const back = new Set(failures.filter((f) => {
    const rec = fixes[f.key];
    return rec?.fix && rec.done_at && f.at && fixState(rec.fix) === 'done' && Date.parse(f.at) > Date.parse(rec.done_at);
  }).map((f) => f.key));
  for (const f of failures) {
    const rec = fixes[f.key];
    if (!rec?.fix) { fileIt(f); continue; }
    const st = fixState(rec.fix);
    const was = rec.prs?.[f.n];
    if (st === 'gone') prs.push({ ...f, call: 'person', fix: rec.fix, why: `${rec.fix}, the fix started for it, failed` });
    else if (st !== 'done') prs.push({ ...f, call: 'wait', fix: rec.fix });
    else if (was?.rerun === f.head) prs.push({ ...f, call: 'person', fix: rec.fix, why: `it failed the same way when it was run again after ${rec.fix} fixed it` });
    else if (back.has(f.key)) fileIt(f);
    else prs.push({ ...f, call: 'rerun', fix: rec.fix });
  }
  return { file: [...file.values()], prs };
}

// The fix ticket for one failure on `prs` ([{ n, ticket }]), as desk-jira's Bug template:
// { summary, body }. `repo` is owner/name, `base` the default branch.
export function fixTicket({ workflow, line, run, url, prs }, { repo, base, today = new Date().toISOString().slice(0, 10) }) {
  const err = line ?? NO_ERROR_LINE;
  const short = clipText(err, 90);
  const list = prs.map((p) => `#${p.n} (${p.ticket})`).join(', ');
  const runRef = url ?? `run ${run}`;
  const summary = `evidence workflow ${workflow} fails on every PR: ${short}`;
  const body = `## Problem
The evidence workflow \`${workflow}\` failed on ${prs.length === 1 ? 'a draft PR' : `${prs.length} draft PRs`} with the same error, so none of their screenshots were taken. The failure is in the workflow, its script or the repo's CI, not in the PRs, and every PR waits on this ticket.

## Where seen
${repo} · ${runRef} · PRs ${list} · seen ${today}

## Steps to reproduce
1. Run \`gh workflow run ${workflow} --repo ${repo} --ref ${base} -f pr=${prs[0].n}\`.
2. Read the run's log with \`gh run view <run id> --repo ${repo} --log-failed\`.

**Expected:** the run takes the screenshots and writes them into the PR body.
**Actual:** it fails with \`${err}\`.

## Diagnosis
Read from ${runRef} (run id ${run}).
First error line: \`${err}\`.
Suggested fix: read the full log, find what the workflow or its script needs that it no longer gets, and fix it in the repo on ${base}.

## Acceptance criteria
1. AC1: Given a draft PR with \`_drag <file>_\` cells and an \`evidence\` block, when \`${workflow}\` runs for it on ${base}, then it no longer fails with \`${err}\`.

## Verification
* Unit: none, as the workflow runs only on GitHub.
* Manual: once this merges, the next desk pass starts \`${workflow}\` again on ${list}, and each run's conclusion is read there.

## Design
No UI.

## Out of scope
* The PRs' own changes.

## Decisions
* ${today} desk: a failed evidence run is fixed for the repo by a worker, not handed to the person one PR at a time. Where the fix needs a secret or a dashboard setting only the person holds, the worker parks naming that setting and why.

## Build on
* \`.github/workflows/${workflow}\` and the script it runs.
`;
  return { summary, body };
}

// `gh`'s arguments to start the evidence workflow for PR n: on `ref`, the default branch whose code it
// runs, with the PR number its one input. The pass (pass.mjs startEvidence) and dispatchCall both use it.
export const evidenceRunArgs = (workflow, repo, ref, n) => ['workflow', 'run', workflow, '--repo', repo, '--ref', ref, '-f', `pr=${n}`];

// A worker's own dispatch of §4 Evidence workflow, which it may start from the moment its draft PR
// opens, before the queue records the PR. Its settings allow only
// `node <bin>/evidence.mjs dispatch <its branch> <n>`, the branch fixed by the rule. A `pr=*` rule
// could not hold the number to digits, as the shell expands an unquoted `*` against files the worker
// writes, so this checks the arguments instead and starts the run with evidenceRunArgs, on the config
// row's default branch, never a batch base.
//
//   node evidence.mjs dispatch <branch> <pr>
//
// `view` is gh pr view's { headRefName, state, isCrossRepository } for the PR, or null when it could
// not be read; `hold` why the PR, having a preview database, takes no run of this workflow
// (preview-db.mjs evidenceHold), or null. -> { args } for `gh`, or { refused } saying why.
export function dispatchCall({ argv, view, workflow, repo, ref, allowed, hold = null }) {
  if (argv.length !== 2) return { refused: 'usage: evidence.mjs dispatch <branch> <pr>' };
  const [branch, pr] = argv;
  if (!isPrNumber(pr)) return { refused: `"${pr}" is not a PR number` };
  if (!allowed) return { refused: '§3 worker-workflow-dispatch is not yes' };
  if (!workflow) return { refused: '§4 Evidence workflow names no usable workflow' };
  if (!repo) return { refused: 'no §0 GitHub repo' };
  const notOwn = ownOpenPrRefusal(branch, pr, view);
  if (notOwn) return { refused: notOwn };
  if (hold) return { refused: hold };
  return { args: evidenceRunArgs(workflow, repo, ref, pr) };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
function dispatch(argv) {
  const safe = (f) => { try { return f(); } catch { return null; } };
  const repo = safe(ghRepo);
  const row = parseEvidenceRow(safe(() => configValues('evidence-workflow')));
  const view = readPrView(repo, argv[1]);
  const call = dispatchCall({
    argv, view, workflow: row?.workflow ?? null, repo,
    ref: String(safe(() => configValue('default-branch')) ?? '').trim() || 'main',
    allowed: safe(() => permission('worker-workflow-dispatch')) === 'yes',
    hold: safe(() => evidenceHold(stateDir(), argv[1])),
  });
  if (call.refused) { console.error(`evidence.mjs: refused: ${call.refused}`); process.exit(1); }
  const r = spawnSync('gh', call.args, { stdio: 'inherit' });
  if (r.error) { console.error(`evidence.mjs: ${r.error.message}`); process.exit(1); }
  process.exit(r.status ?? 1);
}
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { dispatch };
if (isMain) {
  const [cmd, ...argv] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: evidence.mjs dispatch <branch> <pr>'); process.exit(2); }
  SUBCOMMANDS[cmd](argv);
}
