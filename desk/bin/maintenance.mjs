#!/usr/bin/env node
// The weekly maintenance window, one per computer: at config §3b "Maintenance window" (e.g.
// `Mon 06:30 UTC`) the first pass opens it, and from then every repo's pass starts no new worker and
// lets its own workers finish, stopping any still running after §3b "Maintenance drain limit
// (minutes)" with their sessions kept. Once nothing runs (or other repos' workers have been waited on
// for DRAIN_OTHERS_MIN past the limit), one pass pulls desk-skills fast-forward and installs it, runs
// the reboot check, and restarts the computer where config §3 machine-reboot is `yes` and the check
// found no blocker. At `ask` (unset), or at `yes` with FileVault the only blocker, it hands "ready to
// reboot" to the check-in digest; at `no` it stops there. Spawning resumes once the window is done, or
// after the restart at login.
//
// Every repo's pass calls maintenance() once a pass, and the supervisor's idle tick runs the CLI, so an
// idle batch still gets its window. A repo with no window row follows a window another repo opened.
// Between windows the same call installs desk-skills main once it has passed its checks (auto-release,
// below), so merged work does not wait for the window.
// The state, the record and the lock are machine-wide, in ~/.desk-autopilot/maintenance/
// (DESK_MAINT_DIR overrides): maintenance.json and maintenance.log. A window runs at most once a week,
// and one not opened within START_WITHIN_H hours of its time is missed for that week, so a computer
// that was off on Monday does not drain in the middle of Thursday.
//   node maintenance.mjs step            one step now, outside a pass (the supervisor's idle tick); prints JSON
//   node maintenance.mjs release-check   the release watch's check (release-watch.mjs), which a step starts in
//                                        the background when it is due; its output is release-check.log
//   node maintenance.mjs macos-warning [<checkout>]   what install.sh says when the macOS tests have not
//                                        passed the checkout's commit; prints nothing when they have
//
// Tests stand in for the clock and the commands: DESK_MAINT_NOW (ISO), DESK_BOOT_TIME (ISO or epoch
// seconds), DESK_SOURCE_CHECKOUT (the desk-skills checkout), DESK_REBOOT_CHECK_CMD and DESK_RESTART_CMD
// (each run with sh -c).
import { readFileSync, writeFileSync, appendFileSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { parsedFile } from './parse-cache.mjs';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { uptime } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { readRegistry } from './claude-logins.mjs';
import { readWorkers } from './codex-worker.mjs';
import { logFresh, workerLive } from './desk-q-audit.mjs';
import { alive } from './dir-lock.mjs';
import { ghMerged } from './merge-log.mjs';
import { readSettled } from './moved-out.mjs';
import { takeBorrowLock, tryBorrowLock, otherQueues } from './borrow.mjs';
import { gitIn, mainCommitsBetween, readInstalled } from './installed.mjs';
import { gitAnswer } from './git-answers.mjs';
import { addAsk } from './asks.mjs';
import { addFindings, findingEntry } from './findings-log.mjs';
import { MACOS_SHARD, TESTED_SHA, macosShardFaults, testedSha, timedOut } from './macos-shards.mjs';
import { baseFixHolds, bootTime, runsInCloud, runningHere } from './pass/shared.mjs';

export const WINDOW_ROW = E.CONFIG_ROWS['maintenance-window'].row;
export const DRAIN_ROW = E.CONFIG_ROWS['maintenance-drain'].row;
export const DEFAULT_DRAIN_MIN = 60;
export const START_WITHIN_H = 6;
// How long past the drain limit the window waits on workers in other repos, whose own passes stop
// them; a repo with no orchestrator running stops nothing, and the reboot check then names them.
export const DRAIN_OTHERS_MIN = 30;
// A restart that has not happened this long after it was asked for did not happen.
const RESTART_GRACE_MS = 15 * 60 * 1000;
export const FILEVAULT_ON = 'FileVault is on: after a restart nothing runs until someone logs in';
const UPDATE_TIMEOUT_MS = 10 * 60 * 1000;
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// Phases that hold every new spawn, resumes included.
const HOLDING = ['draining', 'updating', 'checking', 'reboot', 'rebooting'];
// Whether the window is open now, which holds the auto-release (Settings · Desk install says so).
export const windowOpen = (dir = maintDir()) => HOLDING.includes(readState(dir)?.phase);

export const maintDir = () => E.expandHome(process.env.DESK_MAINT_DIR ?? join(E.HOME, '.desk-autopilot', 'maintenance'));
const now = () => (process.env.DESK_MAINT_NOW ? new Date(process.env.DESK_MAINT_NOW) : new Date());
// When this computer last started (pass/shared.mjs bootTime), read the way the pass reads it.
const bootMs = () => bootTime(process.env.DESK_BOOT_TIME, Date.now(), uptime());
const stamp = (d) => d.toISOString().replace(/\.\d+Z$/, 'Z');
const short = (sha) => String(sha ?? '?').slice(0, 12);

// Config §3b "Maintenance window": `<day> HH:MM`, local time, or `<day> HH:MM UTC`. Unset, `none` or
// `off` is no window. -> {off: true} | {ok: true, day, h, m, utc, text} | {bad}
export function parseWindow(raw) {
  if (raw == null || /^\s*(none|off|todo\b)/i.test(raw) || !String(raw).trim()) return { off: true };
  const text = String(raw).trim();
  const m = /^([a-z]+)\s+([01]?\d|2[0-3]):([0-5]\d)(\s+utc)?$/i.exec(text);
  const day = m && m[1].length >= 3 ? DAYS.findIndex((d) => d.startsWith(m[1].toLowerCase())) : -1;
  if (day < 0) return { bad: `config §3b "${WINDOW_ROW}" is "${text}": want a day and a time, e.g. \`Mon 06:30 UTC\`, or \`none\`` };
  return { ok: true, day, h: Number(m[2]), m: Number(m[3]), utc: !!m[4], text };
}

// Config §3b "Maintenance drain limit (minutes)": a whole number; unset is DEFAULT_DRAIN_MIN.
export function drainLimit(raw) {
  if (raw == null || /^\s*todo\b/i.test(raw) || !String(raw).trim()) return { minutes: DEFAULT_DRAIN_MIN };
  if (/^\s*\d+\s*$/.test(raw)) return { minutes: Number(raw) };
  return { minutes: DEFAULT_DRAIN_MIN, bad: `config §3b "${DRAIN_ROW}" is "${raw}": want a whole number of minutes; read as ${DEFAULT_DRAIN_MIN}` };
}

// The latest start of the window at or before `at`.
export function windowStart(w, at) {
  for (let back = 0; back < 8; back++) {
    const d = w.utc
      ? new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - back, w.h, w.m))
      : new Date(at.getFullYear(), at.getMonth(), at.getDate() - back, w.h, w.m);
    if ((w.utc ? d.getUTCDay() : d.getDay()) === w.day && d <= at) return d;
  }
  return null;
}

// ---- state and record --------------------------------------------------------------------------
export const stateFile = (dir) => join(dir, 'maintenance.json');
export const logFile = (dir) => join(dir, 'maintenance.log');
export function readState(dir) {
  try { return JSON.parse(readFileSync(stateFile(dir), 'utf8')); } catch { return null; }
}
const writeState = (dir, s) => { mkdirSync(dir, { recursive: true }); writeFileSync(stateFile(dir), `${JSON.stringify(s, null, 2)}\n`); };
const record = (dir, at, text) => { mkdirSync(dir, { recursive: true }); appendFileSync(logFile(dir), `== ${stamp(at)} ${text}\n`); };
// Notes the check-in digest has not necessarily read yet survive into the next window.
const keptNotes = (s) => (s?.notes ?? []).slice(-20);

// What the window hands the check-in digest: {at, text}, oldest first.
export const digestNotes = (dir = maintDir()) => (readState(dir)?.notes ?? []).filter((n) => n?.at && n.text);

// This repo's slug, for what the machine-wide state says about it.
const selfSlug = () => { try { return E.repoSlug(); } catch { return 'this repo'; } };

// A worker running on this computer (pass/shared.mjs): the window neither waits for a cloud session nor
// stops it, in any repo.
export { runningHere };

// A queue's workers running on this computer, as rows stopForWindow can stop: its running tickets, and
// its base conflict fix while one runs (pass.mjs keeps it on the queue as `base_fix`, not as a ticket,
// and runs it in the base worktree here). A base fix the window already stopped (`resume`), or
// one that exited at its used-up credit (baseFixHolds), is not running.
export function runningWorkers(q) {
  const rows = Object.values(q?.tickets ?? {}).filter(runningHere);
  const bf = q?.base_fix;
  if (baseFixHolds(bf) && !bf.resume) rows.push({ key: E.baseFixKey(q.base ?? 'base'), session_id: bf.running, base_fix: true });
  return rows;
}

// Running workers in every other repo's queue (with `self`, this repo's too) that `where` keeps, and
// the queues that cannot be read. `rows(q)` picks a queue's rows to judge (runningWorkers by default),
// and `label(t)` adds to each one's name. `selfView`, the calling pass's queue with its unwritten
// changes, stands in for this repo's file, which can lag what the pass has already decided.
function othersRunning(selfQueue, { self = false, selfView = null, where = () => true, rows = runningWorkers, label = () => '' } = {}) {
  const queues = otherQueues({ self: selfQueue });
  if (self && selfView) queues.unshift({ slug: selfSlug(), q: selfView });
  else if (self && selfQueue && existsSync(selfQueue)) {
    try { queues.unshift({ slug: selfSlug(), q: readSettled(selfQueue) }); } catch (e) { queues.unshift({ slug: selfSlug(), error: e.message }); }
  }
  const running = []; const unreadable = [];
  for (const { slug, batch, q, error } of queues) {
    if (error) unreadable.push(`${slug}'s queue cannot be read, so its workers cannot be counted (${error})`);
    // The queue's state folder, where its workers' logs are: this pass's own, or the batch's.
    const state = slug === selfSlug() && batch === undefined ? E.stateDir() : E.batchPaths(slug, batch ?? null).state;
    for (const t of rows(q)) if (where(t, slug, state)) running.push(`${slug} ${t.key}${label(t)}`);
  }
  return { running, unreadable };
}

// Stops one of this repo's workers by its registry pid, with its session kept, and queues it to
// resume after the window (pass.mjs resumes `resume=maintenance` without counting it as a kill; a Codex
// build, which keeps no session to resume, waits for a requeue instead: codex-attempt.mjs).
// `live` is the session registry (null when it could not be read), `setQueue(key, fields)` -> {ok, why}.
// A base conflict fix (runningWorkers) is stopped the same way, and its try kept open with
// `resume: 'maintenance'`, so pass.mjs resumes it as the same try rather than ending it: `setBaseFix()`
// -> {ok, why} writes that.
export function stopForWindow(t, { live, kill, setQueue, setBaseFix }) {
  if (!Array.isArray(live)) return { ok: false, why: 'the session registry could not be read' };
  const a = live.find((x) => x.sessionId === t.session_id);
  if (a && !a.pid) return { ok: false, why: `no pid for session ${t.session_id}` };
  if (a?.pid) kill(a.pid);
  const r = t.base_fix ? (setBaseFix?.() ?? { ok: false, why: 'no way to record the base fix here' })
    : setQueue(t.key, ['state=triaged', 'resume=maintenance', 'resume_why=stopped for the maintenance window']);
  return r.ok ? { ok: true, pid: a?.pid } : { ok: false, why: `queue write refused: ${r.why}` };
}

// ---- the steps' commands -----------------------------------------------------------------------
// A git question about fixed commits git has answered before is answered from git-answers.mjs.
const run = (cmd, args, opts = {}) => {
  const ask = () => spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  const r = cmd === 'git' && !opts.env ? gitAnswer(args, ask) : ask();
  return { ok: r.status === 0, status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim(), stdout: String(r.stdout ?? '').trim(), error: r.error?.message };
};
const shell = (cmd, opts) => run('sh', ['-c', cmd], opts);
const lastLine = (s) => String(s ?? '').split('\n').filter(Boolean).pop() ?? '';
const said = (r) => lastLine(r.out) || r.error || `exit ${r.status}`;

// The clean clone install.sh installs from (<desk home>/src), which holds only committed work, so a
// change left uncommitted in the source checkout never reaches an install. The release fetches,
// fast-forwards and installs it; with no clone yet (desk installed before it), the source checkout.
export const installClone = () => join(E.deskHome(), 'src');
export const releaseSource = () => (existsSync(join(installClone(), '.git')) ? installClone() : E.sourceCheckout());

// Why the checkout cannot fast-forward to `to` as it stands, or null: commits `to` does not have (an
// install would carry them unchecked), changes to tracked files, or untracked files at a path the incoming commits write (a file there, or one under a directory they
// add). Untracked files nothing incoming touches stay where they are.
function incomingBlock(git, dir, to) {
  if (!git('merge-base', '--is-ancestor', 'HEAD', to).ok) return `${dir} has commits on main that ${short(to)} does not, so nothing was pulled or installed`;
  if (git('status', '--porcelain', '--untracked-files=no').out) return `${dir} has uncommitted changes to tracked files, so nothing was pulled or installed`;
  const untracked = git('ls-files', '--others', '--exclude-standard').out.split('\n').filter(Boolean);
  if (!untracked.length) return null;
  const incoming = git('diff', '--name-only', '--no-renames', 'HEAD', to).out.split('\n').filter(Boolean);
  const hit = untracked.filter((u) => incoming.some((p) => u === p || u.startsWith(`${p}/`) || p.startsWith(`${u}/`)));
  return hit.length ? `${dir} has untracked files the incoming commits would overwrite (${hit.slice(0, 5).join(', ')}${hit.length > 5 ? `, ${hit.length - 5} more` : ''}), so nothing was pulled or installed` : null;
}

// Fast-forward the desk-skills checkout from origin and install it, as /desk-update does: only on a
// clean `main`. With `to`, a commit already fetched, it fast-forwards to exactly that commit and only
// untracked files in its way block it. `merges` counts main's own commits since `from`, the installed
// commit where the new head is past it and else the old head (first parent only), so a PR merged with a
// merge commit is one however many commits its branch held.
// -> {ok, old, from, new, merges, restarted} | {ok: false, why, old}
// main's own commits after `from`, up to `to` in checkout `dir`, as installed.mjs counts them; 0 when git
// could not count them.
const pendingMerges = (dir, from, to, timeout) => mainCommitsBetween(gitIn(dir, timeout), from, to) ?? 0;
export function updateDesk(dir = releaseSource(), { to = null } = {}) {
  if (!dir || !existsSync(dir)) return { ok: false, why: `no desk-skills checkout (${dir ?? `${join(E.deskHome(), 'source-checkout')} names none`})` };
  const git = (...a) => run('git', ['-C', dir, ...a]);
  const old = git('rev-parse', 'HEAD').out;
  const branch = git('branch', '--show-current').out;
  if (branch !== 'main') return { ok: false, old, why: `${dir} is on ${branch || 'a detached HEAD'}, not main, so nothing was pulled or installed` };
  const blocked = to ? incomingBlock(git, dir, to) : git('status', '--porcelain').out ? `${dir} has uncommitted changes, so nothing was pulled or installed` : null;
  if (blocked) return { ok: false, old, why: blocked };
  const pull = to ? git('merge', '--ff-only', '-q', to) : git('pull', '--ff-only', '-q', 'origin', 'main');
  if (!pull.ok) return { ok: false, old, why: `git ${to ? 'merge' : 'pull'} --ff-only failed in ${dir}: ${said(pull)}` };
  const head = git('rev-parse', 'HEAD').out;
  // Counted from the installed commit where it is behind the new head, as install.sh's record step counts
  // the release watch's row (installed.mjs), so the log and the row give the same figure.
  const inst = readInstalled()?.commit;
  const from = inst && inst !== head && git('merge-base', '--is-ancestor', inst, head).ok ? inst : old;
  const merges = from === head ? 0 : pendingMerges(dir, from, head);
  // Main and ancestry are checked above; `to` may be a tested commit behind an origin that moved since.
  // DESK_RELEASE_INSTALL: install.sh leaves out what it tells a person about the macOS tests (macosWarning).
  const done = run(join(dir, 'install.sh'), ['--any-branch'], { cwd: dir, timeout: UPDATE_TIMEOUT_MS, env: { ...process.env, DESK_RELEASE_INSTALL: '1' } });
  if (!done.ok) return { ok: false, old, new: head, why: `install.sh failed in ${dir}: ${said(done)}` };
  return { ok: true, old, from, new: head, merges, restarted: restartedDrivers(done.out) };
}

// The merge drivers install.sh restarted (installed.mjs restartDriver's line), as "<who> (pid <old> -> <new>)".
// install.sh prints each line twice (its section and its summary). One left running is not named.
function restartedDrivers(out) {
  const found = String(out ?? '').split('\n')
    .map((l) => /^\s*merge driver for (.+?): restarted on the new code \(pid (\d+) -> (\d+)\)/.exec(l))
    .filter(Boolean).map(([, who, from, to]) => `${who} (pid ${from} -> ${to})`);
  return [...new Set(found)];
}

// The reboot check's summary, and what stops an unattended restart: anything heavy still running (a
// suite, a typecheck, a dev server: a session is behind it) and any worker running in another repo.
// Uncommitted and unpushed work is on disk, so a restart keeps it.
// FileVault on, or not readable, blocks it too: the restarted Mac waits at the disk unlock screen, so
// no supervisor loads until someone logs in. That one is `loginWait` as well, since the computer is
// otherwise ready for a restart a person makes.
export function rebootCheck({ selfQueue = null } = {}) {
  const r = process.env.DESK_REBOOT_CHECK_CMD ? shell(process.env.DESK_REBOOT_CHECK_CMD) : run(process.execPath, [join(E.runBin(), 'reboot-check.mjs')]);
  const summary = r.out.split('\n').find((l) => l.startsWith('summary: ')) ?? null;
  const field = (k) => new RegExp(`\\b${k}=(\\S+)`).exec(summary ?? '')?.[1] ?? null;
  const blockers = [];
  if (!summary) blockers.push(`the reboot check gave no summary (${said(r)})`);
  const heavy = Number(field('heavy') ?? 0);
  if (heavy > 0) blockers.push(`${heavy} heavy process(es) running (test suites, typechecks, dev servers)`);
  else if (!Number.isFinite(heavy)) blockers.push(`could not tell whether anything heavy is running (heavy=${field('heavy')}: ps could not be read)`);
  const o = othersRunning(selfQueue);
  if (o.running.length) blockers.push(`${o.running.length} worker(s) running in another repo (${o.running.join(', ')})`);
  blockers.push(...o.unreadable);
  const fv = field('filevault');
  const loginWait = fv === 'on' ? FILEVAULT_ON
    : fv === 'unknown' ? 'could not tell whether FileVault is on (fdesetup status failed or is missing), so it counts as on: after a restart nothing runs until someone logs in'
      : null;
  if (loginWait) blockers.push(loginWait);
  return { summary, blockers, loginWait };
}

const restart = () => (process.env.DESK_RESTART_CMD
  ? shell(process.env.DESK_RESTART_CMD)
  : run('osascript', ['-e', 'tell application "System Events" to restart']));

// ---- auto-release ------------------------------------------------------------------------------
// Between windows, a pass installs desk-skills main once origin/main has moved past the installed
// commit and main's `tests` check passed on it, so merged work runs within minutes. While the head's
// check has not passed, it installs the newest commit between the two whose check has. Either way the
// commit must also have passed the macOS lane (macosCheck), so it installs the newest commit at or
// below that one the lane has passed, and waits on macOS while the lane has passed none. While no commit
// passed both, it re-runs, once, the cancelled tests run of a commit the lane passed, and past STALL_MS
// raises a serious desk finding and a needs-you item naming what each candidate lacks (unblock). It waits while
// any repo has a worker at Stage 7 (opening its PR) that can still push (stage7Gone), up to a bound
// (stage7Wait), and does nothing while
// a window is open. Its state is release.json beside the window's: when origin was last fetched, the
// last reason recorded for a commit, the last commit whose check failed with the repo that pushes it,
// the wait on Stage 7 sessions, each tests run re-run and when the stall began, and the wait on macOS
// with the shard that failed it (macos_wait, which desk-q and needs-you read), and the macOS run whose
// timed-out shards it last re-ran (macos_rerun). Tests stand in for the check with
// DESK_RELEASE_CHECK_CMD (run with sh -c, the commit appended; it prints success, pending, cancelled or
// failure).
export const RELEASE_CHECK = 'tests';
export const FETCH_EVERY_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 60 * 1000;
export const releaseFile = (dir) => join(dir, 'release.json');
export const readRelease = (dir) => { try { return JSON.parse(readFileSync(releaseFile(dir), 'utf8')) ?? {}; } catch { return {}; } };
// readRelease's answer for a reader that changes nothing, parsed again only once the file changes
// (parse-cache.mjs). Shared by every caller: read it, never change it.
const seenRelease = (dir) => parsedFile('release', releaseFile(dir), () => readRelease(dir));
const writeRelease = (dir, s) => { mkdirSync(dir, { recursive: true }); writeFileSync(releaseFile(dir), `${JSON.stringify(s, null, 2)}\n`); };

// main's `tests` check on `sha`: {state: 'success' | 'pending' | 'failure', word} | {error}. A check
// not started yet is pending, and so is a cancelled one, which is read again on later passes; any
// other conclusion but success is a failure. Only gh's stdout is read, and a line that is not a check's
// state or conclusion is unread, never a verdict.
const CHECK_WORD = /^[a-z_]+$/;
const checkCall = (dir, sha) => {
  const jq = `[.check_runs[] | select(.name == "${RELEASE_CHECK}")] | sort_by(.started_at) | last | if . == null then "pending" elif .status != "completed" then "pending" else .conclusion end`;
  return process.env.DESK_RELEASE_CHECK_CMD
    ? ['sh', ['-c', `${process.env.DESK_RELEASE_CHECK_CMD} ${sha}`], { cwd: dir }]
    : ['gh', ['api', `repos/{owner}/{repo}/commits/${sha}/check-runs?check_name=${RELEASE_CHECK}`, '--jq', jq], { cwd: dir, timeout: FETCH_TIMEOUT_MS }];
};
export const releaseCheck = (dir, sha) => checkAnswer(run(...checkCall(dir, sha)));
// The same read without blocking: Desk's server (desk-ui-settings.mjs installView) answers other
// requests while gh runs.
export function releaseCheckAsync(dir, sha) {
  const [cmd, args, opts] = checkCall(dir, sha);
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', ...opts }, (err, stdout, stderr) => resolve(checkAnswer({
      ok: !err, status: err ? (Number.isInteger(err.code) ? err.code : null) : 0,
      out: `${stdout ?? ''}${stderr ?? ''}`.trim(), stdout: String(stdout ?? '').trim(), error: err && !Number.isInteger(err.code) ? err.message : undefined,
    })));
  });
}
function checkAnswer(r) {
  const word = lastLine(r.stdout).trim().toLowerCase();
  if (!r.ok || !word) return { error: said(r) };
  if (!CHECK_WORD.test(word)) return { error: `not a check conclusion: ${cutText(word, 120)}` };
  if (word === 'success') return { state: 'success', word };
  if (['pending', 'queued', 'in_progress', 'waiting', 'requested', 'cancelled'].includes(word)) return { state: 'pending', word };
  return { state: 'failure', word };
}

// The macOS lane (.github/workflows/nightly-macos.yml) on `sha`, which must also have passed before a
// commit is installed, so a macOS-only break never reaches the person's machines. It passed where a
// run on that commit concluded success with each of its suite shard jobs (MACOS_SHARD) a
// success; a run that only planned, skipping the suite, does not count. A scheduled run tests the newest
// main commit whose tests check passed, not always its own head: each shard job's name ends `on <sha>`,
// the commit it tested (a run from before that tested its head). It runs every 6 hours, so most commits
// are never tested. `runs` is a memo for one auto-release step, and `near` in it the commits not
// installed yet: a run on one of them may have tested `sha`, an older one. `seen` (release.json's
// macos_runs) keeps each run's verdict between passes, {stamp, pass}: the commit it passed or false, read
// at the attempt and update time in `stamp` (runStamp). A run re-run since (a new attempt under the same
// id) or updated since has its jobs read again; so does a verdict kept without a stamp. A run with a job
// still queued or running is read again next pass, its verdict kept neither way. Tests stand in for it
// with DESK_RELEASE_MACOS_CMD (run with sh -c, the commit appended; it prints success for a commit the
// lane passed). -> {state: 'success' | 'none'} | {error}
export const MACOS_WORKFLOW = 'nightly-macos.yml';
// The successful runs read, a step at a time: about 25 days of the lane on a busy main.
const MACOS_RUNS = 100;
// A listed run's attempt and update time: a verdict read at another stamp, or by a desk that did not know
// `macOS picked shard`, is read again.
const runStamp = (x) => `picked:${x.attempt ?? ''}@${x.updatedAt ?? ''}`;
const fresh = (kept, x) => kept != null && typeof kept === 'object' && !Array.isArray(kept) && kept.stamp === runStamp(x);
// A run's jobs, as `gh run view --json jobs` gives them, with one still queued or running (no conclusion yet).
const JOBS_PENDING = 'any(.jobs[]; (.status // "completed") != "completed" or (.conclusion // "") == "")';
// Only gh's stdout is read. What macosCheck's jq prints for a run: the commit its shards tested, head,
// skipped or pending; any other line is unread, never kept, and a kept verdict not a commit or false is
// read again.
const MACOS_WORD = /^(?:[0-9a-f]{7,40}|head|skipped|pending)$/;
const SHA = /^[0-9a-f]{7,40}$/;
const keptPass = (kept) => kept.pass === false || SHA.test(String(kept.pass));
const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };
// A `gh run list --json` read: its runs, each with an id, else null.
const runList = (r) => { const list = parsed(r.stdout); return Array.isArray(list) && list.every((x) => x?.databaseId != null) ? list : null; };
// A workflow's runs, newest first, narrowed by gh's own flags. -> {list} | {error}
function workflowRuns(dir, workflow, fields, ...flags) {
  const l = run('gh', ['run', 'list', '--workflow', workflow, ...flags, '--json', fields], { cwd: dir, timeout: FETCH_TIMEOUT_MS });
  const list = runList(l);
  return l.ok && list ? { list } : { error: said(l) };
}
// The macOS lane's runs on every branch, whatever their state: they all share one concurrency group.
const laneRuns = (dir) => workflowRuns(dir, MACOS_WORKFLOW, 'databaseId,headBranch,headSha,status,attempt', '--limit', '20');
// A macOS run's shard jobs. -> {jobs} | {pending: true} while a job is queued or running | {error}
function shardJobs(dir, id) {
  const jq = `if ${JOBS_PENDING} then "pending" else [.jobs[] | select(.name | test("${MACOS_SHARD}")) | {name, conclusion, startedAt, completedAt}] end`;
  const v = run('gh', ['run', 'view', id, '--json', 'jobs', '--jq', jq], { cwd: dir, timeout: FETCH_TIMEOUT_MS });
  if (v.ok && v.stdout === 'pending') return { pending: true };
  const jobs = parsed(v.stdout);
  if (v.ok && Array.isArray(jobs) && jobs.every((j) => typeof j?.name === 'string')) return { jobs };
  return { error: `the jobs of macOS run ${id} could not be read (${v.ok ? `gh printed ${cutText(lastLine(v.stdout), 120) || 'nothing'}, not its jobs` : said(v)})` };
}
// Its shards that timed out or failed, or null when none did and none passed: no shard ran.
function shardFaultsOf(jobs) {
  const shards = macosShardFaults(jobs);
  return shards.length || jobs.some((j) => j.conclusion === 'success') ? shards : null;
}
export function macosCheck(dir, sha, { runs, seen, near = null }) {
  if (process.env.DESK_RELEASE_MACOS_CMD) {
    const r = shell(`${process.env.DESK_RELEASE_MACOS_CMD} ${sha}`, { cwd: dir });
    if (!r.ok) return { error: said(r) };
    return { state: lastLine(r.stdout).trim().toLowerCase() === 'success' ? 'success' : 'none' };
  }
  if (!runs.list) {
    const r = run('gh', ['run', 'list', '--workflow', MACOS_WORKFLOW, '--branch', 'main', '--status', 'success', '--limit', String(MACOS_RUNS), '--json', 'databaseId,headSha,attempt,updatedAt'], { cwd: dir, timeout: FETCH_TIMEOUT_MS });
    const list = runList(r);
    if (!r.ok || !list) return { error: `the macOS lane's runs could not be read (${said(r)})` };
    runs.list = list;
    // Only the runs still listed are kept between passes.
    const ids = new Set(list.map((x) => String(x.databaseId)));
    for (const id of Object.keys(seen)) if (!ids.has(id)) delete seen[id];
  }
  for (const x of runs.list.filter((y) => y.headSha === sha || near?.has(y.headSha))) {
    const id = String(x.databaseId);
    // A run found still running is read once a step.
    if (runs.pending?.has(id)) continue;
    if (!fresh(seen[id], x) || !keptPass(seen[id])) {
      const jq = `if ${JOBS_PENDING} then "pending" else [.jobs[] | select(.name | test("${MACOS_SHARD}"))] | if length > 0 and all(.conclusion == "success") then ((.[0].name | capture("${TESTED_SHA}") | .s) // "head") else "skipped" end end`;
      const r = run('gh', ['run', 'view', id, '--json', 'jobs', '--jq', jq], { cwd: dir, timeout: FETCH_TIMEOUT_MS });
      const word = lastLine(r.stdout).trim();
      if (!r.ok || !word) return { error: `the jobs of macOS run ${id} could not be read (${said(r)})` };
      if (!MACOS_WORD.test(word)) { delete seen[id]; return { error: `the jobs of macOS run ${id} could not be read (gh printed ${cutText(word, 120)}, not a commit)` }; }
      if (word === 'pending') { delete seen[id]; (runs.pending ??= new Set()).add(id); continue; }
      seen[id] = { stamp: runStamp(x), pass: word === 'skipped' ? false : word === 'head' ? x.headSha : word };
    }
    const passed = seen[id].pass;
    if (passed && (passed === sha || sha.startsWith(passed))) return { state: 'success' };
  }
  return { state: 'none' };
}

export const macosFaultText = (f) => `${f.shards.map((x) => `${x.name} ${x.why}`).join(', ')} in run ${f.run} on ${short(f.sha)}`;

// The shards the newest finished run of the macOS lane that tested a commit in `line` (main's commits
// after the installed one) timed out or failed: {run, sha, shards} | null | {error}, `sha` the commit
// its shards tested (their names' ` on <sha>`, else the run's head). null when that run passed, or its
// shards ran without one timing out or failing. A run that tested the installed commit or an older one
// is passed over, whatever its head: its failure is not what holds main's newer commits. So is a run in
// which no shard ran, whatever its conclusion: one cancelled while waiting, or a plan-only run that
// succeeded by skipping the suite, neither clears nor masks an older run's failed shard. `faults`
// (release.json's macos_faults) keeps each read run's {stamp, fault} between passes, for the runs still
// listed: fault its {sha, shards}, null for one passed over, read again as macosCheck's verdicts are once
// the run's stamp changes; a run with a job still queued or running is passed over and kept neither way. Where DESK_RELEASE_MACOS_CMD stands in for the lane,
// DESK_RELEASE_MACOS_FAULT_CMD (run with sh -c) prints this as JSON, else there is none.
const MACOS_FAULT_RUNS = 20;
function macosFault(dir, line, faults) {
  if (process.env.DESK_RELEASE_MACOS_CMD) {
    if (!process.env.DESK_RELEASE_MACOS_FAULT_CMD) return null;
    const r = shell(process.env.DESK_RELEASE_MACOS_FAULT_CMD, { cwd: dir });
    try { return r.ok ? JSON.parse(lastLine(r.stdout)) : { error: said(r) }; } catch { return { error: `not JSON: ${lastLine(r.stdout)}` }; }
  }
  const r = run('gh', ['run', 'list', '--workflow', MACOS_WORKFLOW, '--branch', 'main', '--status', 'completed', '--limit', String(MACOS_FAULT_RUNS), '--json', 'databaseId,headSha,conclusion,attempt,updatedAt'], { cwd: dir, timeout: FETCH_TIMEOUT_MS });
  const list = runList(r);
  if (!r.ok || !list) return { error: `the macOS lane's runs could not be read (${said(r)})` };
  const ids = new Set(list.map((x) => String(x.databaseId)));
  for (const id of Object.keys(faults)) if (!ids.has(id)) delete faults[id];
  for (const x of list) {
    const id = String(x.databaseId);
    if (!line.has(x.headSha)) continue;
    if (!fresh(faults[id], x)) {
      const v = shardJobs(dir, id);
      if (!v.jobs) { delete faults[id]; if (v.pending) continue; return v; }
      const shards = shardFaultsOf(v.jobs);
      faults[id] = { stamp: runStamp(x), fault: shards ? { sha: testedSha(v.jobs) ?? x.headSha, shards } : null };
    }
    const f = faults[id].fault;
    if (!f) continue;
    const sha = line.has(f.sha) ? f.sha : [...line].find((c) => c.startsWith(f.sha));
    if (!sha) continue;
    return f.shards.length ? { run: id, sha, shards: f.shards } : null;
  }
  return null;
}

// The macOS lane's newest finished run on main that ran a shard has the shards that did not pass run again,
// once, where its first attempt had one time out (`gh run rerun --failed`, which takes the cancelled jobs too
// and leaves the passed ones): a slow runner, not the code, is the usual cause. Whatever commit that run
// tested and whatever else holds the release, as the red-main alarm waits for the re-run either way
// (tests/ci_main_red.mjs RERUN_WAIT_MS). Only while no run of the lane is queued or running on any branch:
// they share one concurrency group, where the next run would replace a waiting re-run. The run's attempt
// keeps it to once across computers, and release.json's macos_rerun ({run, sha, at}) while GitHub's list still
// shows the first attempt. Called when origin is fetched; one that cannot be read or started is tried again at
// the next fetch. Not where DESK_RELEASE_MACOS_CMD stands in for the lane.
function rerunTimedOut({ dir, src, s, save, at, lines }) {
  if (process.env.DESK_RELEASE_MACOS_CMD) return;
  const unread = (why) => { lines.push(`release: could not look for timed-out macOS shards to re-run: ${why}; tried again at the next fetch`); };
  const live = laneRuns(src);
  if (live.error) return unread(`the macOS lane's runs could not be read (${live.error})`);
  for (const x of live.list.filter((y) => y.headBranch === 'main' && y.status === 'completed')) {
    const id = String(x.databaseId);
    const v = shardJobs(src, id);
    if (v.error) return unread(v.error);
    const shards = v.jobs && shardFaultsOf(v.jobs);
    if (!shards) continue;
    if (x.attempt !== 1 || !shards.some(timedOut) || s.macos_rerun?.run === id) return;
    const sha = testedSha(v.jobs) ?? x.headSha;
    const what = `the shards of macOS run ${id} on ${short(sha)} that did not pass (${shards.map((f) => f.name).join(', ')})`;
    if (live.list.some((y) => y.status !== 'completed')) {
      lines.push(`release: ${what} are re-run once no macOS run is queued or running, unless a newer run settles it first`);
      return;
    }
    const r = run('gh', ['run', 'rerun', id, '--failed'], { cwd: src, timeout: FETCH_TIMEOUT_MS });
    if (!r.ok) { lines.push(`release: could not re-run ${what}: ${said(r)}; tried again at the next fetch`); return; }
    s.macos_rerun = { run: id, sha, at: at.toISOString() };
    save();
    const text = `re-ran ${what}, once`;
    record(dir, at, `release: ${text}`);
    lines.push(`release: ${text}`);
    return;
  }
}
// Whether that re-run may still be waiting or running: started this step, unfinished, or unreadable.
function rerunLive(src, s, at) {
  if (!s.macos_rerun) return false;
  if (s.macos_rerun.at === at.toISOString()) return true;
  const live = laneRuns(src);
  return !live.list || live.list.some((x) => String(x.databaseId) === s.macos_rerun.run && x.status !== 'completed');
}

// When desk has been waiting on macOS this long behind main, desk-q and needs-you say so.
export const MACOS_WAIT_NOTICE_MS = 12 * 3600e3;
// release.json's macos_wait while the installed commit is still the one it names and has been behind
// main past MACOS_WAIT_NOTICE_MS: {base, head, since, fault}, else null.
export function macosWait({ dir = maintDir(), at = Date.now(), installed = readInstalled()?.commit } = {}) {
  const w = readRelease(dir).macos_wait;
  if (!w?.since || !w.base || (installed && installed !== w.base)) return null;
  return at - Date.parse(w.since) > MACOS_WAIT_NOTICE_MS ? w : null;
}
// The wait in words: how long, the reason and the shard.
const macosWaitWhy = (w) => (w.fault ? `the macOS lane failed: ${macosFaultText(w.fault)}` : 'the macOS lane has passed no commit since');
// Without its age, which moves each minute: what a put-off of it is keyed on.
export const macosWaitHeld = (w) => `installed at ${short(w.base)} and waiting on macOS: ${macosWaitWhy(w)}`;
export function macosWaitText(w, at = Date.now()) {
  return `desk is ${minutesText(Math.max(0, at - Date.parse(w.since)))} behind main, ${macosWaitHeld(w)}`;
}

// A desk installed before a change to the shard jobs' names (as `macOS picked shard`) cannot
// count a run that passed under the new names, so it waits on macOS until a run tests its own head,
// rare while main moves faster than the schedule. Once the release has waited on macOS past
// MACOS_DISPATCH_MS and a lane run on a commit since the installed one succeeded without a pass it
// could count (a run the step read through gh, so not where DESK_RELEASE_MACOS_CMD stands in), it
// dispatches the lane to test `to`, the newest commit whose tests check passed, whatever untested commits
// main has past it: once per commit (release.json's macos_dispatch, {sha, at, base}). While `to` is main's
// head, the run's shards carry the names an older desk knows. A dispatch that fails is tried again next pass.
export const MACOS_DISPATCH_MS = 6 * 3600e3;
function dispatchStalled({ dir, src, base, to, wait, memo, s, save, at, ahead, lines }) {
  const waited = at - Date.parse(wait.since);
  if (!(waited > MACOS_DISPATCH_MS) || !memo.runs.list?.some((x) => memo.near.has(x.headSha))) return;
  if (s.macos_dispatch?.sha === to) return;
  // A dispatch would replace a re-run still waiting its turn.
  if (rerunLive(src, s, at)) { lines.push(`${ahead}; the release dispatches the macOS lane on main once the re-run of macOS run ${s.macos_rerun.run} finishes`); return; }
  const r = run('gh', ['workflow', 'run', MACOS_WORKFLOW, '--ref', 'main', '-f', `sha=${to}`], { cwd: src, timeout: FETCH_TIMEOUT_MS });
  if (!r.ok) { lines.push(`${ahead}; could not dispatch the macOS lane (${MACOS_WORKFLOW}) on ${short(to)}: ${said(r)}; tried again next pass`); return; }
  s.macos_dispatch = { sha: to, at: at.toISOString(), base };
  save();
  const text = `dispatched the macOS lane (${MACOS_WORKFLOW}) on ${short(to)}, main's newest commit whose ${RELEASE_CHECK} check passed: the release has waited on macOS for ${minutesText(waited)} behind the installed ${short(base)}, and a lane run since it succeeded without a pass this desk can count (its shard jobs may be named as this desk does not know)`;
  record(dir, at, `release: ${text}`);
  lines.push(`release: ${text}`);
}

// The newest commit on main's first-parent line after `base`, from `to` down, that the macOS lane
// passed and whose `tests` check passed too (`to`'s already has).
// -> {sha} | {sha: null} | {error}
// releaseCheck, read once a step: `memo.checks` keeps each commit's.
const checkOnce = (src, sha, memo) => {
  memo.checks ??= new Map();
  if (!memo.checks.has(sha)) memo.checks.set(sha, releaseCheck(src, sha));
  return memo.checks.get(sha);
};
function newestMacos(git, src, base, to, memo) {
  const line = git('rev-list', '--first-parent', `${base}..${to}`).out.split('\n').filter(Boolean);
  for (const sha of line) {
    const m = macosCheck(src, sha, memo);
    if (m.error) return { error: m.error };
    if (m.state !== 'success') continue;
    if (sha === to) return { sha };
    const c = checkOnce(src, sha, memo);
    if (c.error) return { error: `main's ${RELEASE_CHECK} check on ${short(sha)} could not be read (${c.error})` };
    if (c.state === 'success') return { sha };
  }
  return { sha: null };
}

// What install.sh tells a person installing `dir`'s HEAD by hand, or '' where the macOS lane passed it:
// the newest commit on main the lane has passed, or that GitHub could not be read. release.json's kept
// verdicts save reads, and nothing is written.
export function macosWarning(dir) {
  const git = (...a) => run('git', ['-C', dir, ...a]);
  const line = (range) => { const r = git('rev-list', '--first-parent', range); return r.ok ? r.out.split('\n').filter(Boolean) : []; };
  const head = git('rev-parse', '--verify', '-q', 'HEAD');
  if (!head.ok) return `the macOS tests could not be checked: ${dir} has no commit to look up`;
  const sha = head.out;
  const main = 'refs/remotes/origin/main';
  const memo = { runs: {}, seen: { ...(readRelease(maintDir()).macos_runs ?? {}) }, near: new Set(line(`${sha}..${main}`)) };
  const m = macosCheck(dir, sha, memo);
  if (m.error) return `the macOS tests could not be checked on ${short(sha)}, which is installed anyway: ${m.error}`;
  if (m.state === 'success') return '';
  const not = `the macOS tests have not passed ${short(sha)}, which is installed anyway; `;
  for (const c of line(main)) {
    // Only a run on `c` or a newer commit can have tested it, so older runs' jobs are not read.
    memo.near.add(c);
    const p = macosCheck(dir, c, memo);
    if (p.error) return `${not}the newest commit they have passed could not be read: ${p.error}`;
    if (p.state === 'success') return `${not}the newest commit they have passed is ${short(c)}`;
  }
  return `${not}no commit on main they have passed was found`;
}

// The newest commit on main's first-parent line after `base` and before `head` whose check passed.
// -> {sha} | {sha: null} | {error, at}: a check it could not read, at `at`, stops the look.
function newestPassed(git, src, base, head, memo) {
  const older = git('rev-list', '--first-parent', `${base}..${head}`).out.split('\n').filter(Boolean).slice(1);
  for (const sha of older) {
    const c = checkOnce(src, sha, memo);
    if (c.error) return { error: c.error, at: sha };
    if (c.state === 'success') return { sha };
  }
  return { sha: null };
}

// The commits on main's first-parent line after `base`, from `head` down to `above` (not included; all
// when null), that the macOS lane passed, each with its tests check: what a commit with no install lacks.
// -> {lanes: [{sha, check}]} | {error}
function macosPassed(git, src, base, head, above, memo) {
  const lanes = [];
  for (const sha of git('rev-list', '--first-parent', `${base}..${head}`).out.split('\n').filter(Boolean)) {
    if (sha === above) break;
    const m = macosCheck(src, sha, memo);
    if (m.error) return { error: m.error };
    if (m.state !== 'success') continue;
    const c = checkOnce(src, sha, memo);
    if (c.error) return { error: `main's ${RELEASE_CHECK} check on ${short(sha)} could not be read (${c.error})` };
    if (c.state !== 'success') lanes.push({ sha, check: c });
  }
  return { lanes };
}

// The tests run on main for `sha`, re-run when it was cancelled, and only while no tests push run on
// main is queued or running: pushes to main share one concurrency group (tests.yml), so a re-run joining
// it would replace the run waiting there, or be replaced by the next push. Tests stand in for it with
// DESK_RELEASE_RERUN_CMD (run with sh -c, the commit appended; it prints rerun, running, busy or none).
// -> {state: 'rerun' | 'running' | 'busy' | 'none', id?} | {error}
export function rerunTests(dir, sha) {
  if (process.env.DESK_RELEASE_RERUN_CMD) {
    const r = shell(`${process.env.DESK_RELEASE_RERUN_CMD} ${sha}`, { cwd: dir });
    const word = lastLine(r.stdout).trim().toLowerCase();
    return r.ok && ['rerun', 'running', 'busy', 'none'].includes(word) ? { state: word } : { error: said(r) };
  }
  const runs = (...more) => workflowRuns(dir, 'tests.yml', 'databaseId,status,conclusion', '--branch', 'main', '--event', 'push', ...more);
  const mine = runs('--commit', sha, '--limit', '5');
  if (mine.error) return { error: `the tests runs on ${short(sha)} could not be read (${mine.error})` };
  const x = mine.list[0];
  if (!x) return { state: 'none' };
  if (x.status !== 'completed') return { state: 'running', id: x.databaseId };
  if (x.conclusion !== 'cancelled') return { state: 'none', id: x.databaseId };
  const all = runs('--limit', '20');
  if (all.error) return { error: `main's tests runs could not be read (${all.error})` };
  if (all.list.some((y) => y.status !== 'completed')) return { state: 'busy', id: x.databaseId };
  const r = run('gh', ['run', 'rerun', String(x.databaseId)], { cwd: dir, timeout: FETCH_TIMEOUT_MS });
  return r.ok ? { state: 'rerun', id: x.databaseId } : { error: `gh run rerun ${x.databaseId} failed (${said(r)})` };
}

// How long main may stay ahead with no commit that passed both checks before the person is told.
export const STALL_MS = 12 * 3600e3;
// While no commit since `base` passed both checks: re-runs, once, the tests run of the newest commit the
// macOS lane passed whose run was cancelled (or never finished), so it installs once that passes; and past
// STALL_MS with nothing installed, raises one serious desk finding and one needs-you item naming the check
// each candidate lacks: `to`, the newest commit whose tests check passed (the macOS lane), and each commit
// the lane passed (its tests check), and the cause release.json records: the wait on macOS and the
// lane's last dispatch. `s.reruns` keeps each re-run, `s.stall` when the wait began.
function rerunOnce({ dir, git, src, base, head, above, memo, s, at, lines }) {
  const p = macosPassed(git, src, base, head, above, memo);
  s.macos_runs = memo.seen;
  if (p.error) return p;
  const line = new Set(git('rev-list', `${base}..${head}`).out.split('\n').filter(Boolean));
  s.reruns = Object.fromEntries(Object.entries(s.reruns ?? {}).filter(([sha]) => line.has(sha)));
  // Not main's head: its run may still be waiting its turn.
  const due = p.lanes.find((l) => l.sha !== head && l.check.state === 'pending' && !s.reruns[l.sha]);
  if (due) {
    const r = rerunTests(src, due.sha);
    const on = `${short(due.sha)}, which the macOS lane passed, and whose ${RELEASE_CHECK} check has not passed (${due.check.word})`;
    if (r.error) lines.push(`release: could not re-run main's ${RELEASE_CHECK} run on ${on}: ${r.error}; tried again next pass`);
    else if (r.state === 'running') lines.push(`release: main's ${RELEASE_CHECK} run on ${on} is still running; it installs once that passes`);
    else if (r.state === 'busy') lines.push(`release: main's ${RELEASE_CHECK} run on ${on} is re-run once no ${RELEASE_CHECK} run on main is queued or running, so it neither replaces one waiting nor is replaced`);
    else {
      s.reruns[due.sha] = { at: at.toISOString(), state: r.state, ...(r.id ? { run: r.id } : {}) };
      const text = r.state === 'rerun'
        ? `re-ran main's ${RELEASE_CHECK} run${r.id ? ` ${r.id}` : ''} on ${on}, once; it installs once that passes`
        : `main's ${RELEASE_CHECK} check on ${on} has no cancelled run to re-run, and tests.yml takes no dispatch`;
      record(dir, at, `release: ${text}`);
      lines.push(`release: ${text}`);
    }
  }
  return p;
}
// The cause of a stall release.json records, as sentences after the stall's text: the wait on macOS
// (macos_wait, with the shard that failed it) and the lane's last dispatch behind this base
// (macos_dispatch), else ''.
const stallCause = (s, base) => [
  s.macos_wait?.since ? ` release.json records the wait on macOS since ${s.macos_wait.since}: ${macosWaitWhy(s.macos_wait)}.` : '',
  s.macos_dispatch?.sha && s.macos_dispatch.base === base ? ` The release dispatched the macOS lane on ${short(s.macos_dispatch.sha)} at ${s.macos_dispatch.at}.` : '',
].join('');
async function unblock({ dir, git, src, base, head, to, memo, s, save, at, lines }) {
  const p = rerunOnce({ dir, git, src, base, head, above: null, memo, s, at, lines });
  if (p.error) { save(); return; }
  if (s.stall?.base !== base) s.stall = { base, since: at.toISOString() };
  save();
  if (s.stall.raised || at - Date.parse(s.stall.since) < STALL_MS) return;
  const lacks = [...(to ? [`${short(to)}, the newest commit whose ${RELEASE_CHECK} check passed, lacks the macOS lane`] : []),
    ...p.lanes.map((l) => `${short(l.sha)}, passed by the macOS lane, lacks a passing ${RELEASE_CHECK} check (${l.check.word}${s.reruns[l.sha] ? `, ${s.reruns[l.sha].state === 'rerun' ? 're-run once' : 'no run to re-run'}` : ''})`)];
  const text = `desk-skills main ${short(head)} has been ahead of the installed ${short(base)} for ${minutesText(at - Date.parse(s.stall.since))} with no commit that passed both main's ${RELEASE_CHECK} check and the macOS lane, so nothing installs: `
    + `${lacks.length ? lacks.join('; ') : `no commit since ${short(base)} passed either`}. Re-run the ${RELEASE_CHECK} run of a commit the macOS lane passed, or dispatch the macOS lane (nightly-macos.yml) once main's ${RELEASE_CHECK} check passes.`
    + stallCause(s, base);
  const state = (await releaseWatch()).fyiState(src);
  const done = [];
  if (state) {
    try {
      addFindings([findingEntry({ id: `release-stall-${base}`, source: 'release', at: at.toISOString(), finding: {
        what: `serious: releases stopped: ${text}`, evidence: ['desk/bin/maintenance.mjs', ...lacks], fix: 'Have both checks land on one commit: the macOS lane tests the newest commit whose tests check passed, and the auto-release re-runs a cancelled tests run on a commit the lane passed.' } })], state);
      addAsk(state, text, +at);
      done.push('raised a serious desk finding and a needs-you item');
    } catch (e) { done.push(`could not raise the finding or needs-you item (${lastLine(String(e?.message ?? e))})`); }
  } else done.push('no repo to raise the finding and needs-you item in');
  s.stall.raised = at.toISOString();
  save();
  record(dir, at, `release: ${done[0]}: ${text}`);
  lines.push(`release: ${done[0]}: ${text}`);
}

// A worker at Stage 7, which may be pushing.
const atStage7 = (t) => /^7(\/|$)/.test(String(t.stage ?? '')) || (t.stage == null && String(t.handoff_stage) === '7');
// A ticket handed off to Stage 7 whose session has not started yet: it is triaged with its handoff
// pending (pass.mjs), not running, and its next spawn would start on whatever bin is installed then.
const awaitingStage7 = (t) => t?.handoff === 'pending' && String(t.handoff_stage) === '7' && !runsInCloud(t);
const stage7Rows = (q) => [...runningWorkers(q), ...Object.values(q?.tickets ?? {}).filter((t) => !runningHere(t) && awaitingStage7(t))];

// Whether PR `n` in the repo with slug `slug` has merged; one that cannot be read has not. A pass's `view`
// (pass.mjs keptPr) answers it where given: an open one only waits, and a merged one stays merged.
function prMerged(slug, n, view) {
  let repo = null;
  try { repo = E.repoConfigValue(slug, 'gh-repo'); } catch { /* no config: the slug names it */ }
  repo ??= slug.includes('__') ? slug.replace('__', '/') : null;
  if (!repo || !view) return !!repo && ghMerged(repo, n)?.merged === true;
  try { return view(n, 'state', repo).state === 'MERGED'; } catch { return false; }
}
// Why a Stage 7 row can no longer push, so the release does not wait on it, or null: its PR has merged,
// or it runs here and holds no worker by the rule desk-q and the audit share (workerLive: the registry
// does not list its session and its log in `state` is not still being written), or the registry lists
// its session with a pid that has exited. The registry is read once, and only for a running row; one
// that cannot be read keeps every running row.
export function stage7Gone(view = null) {
  let reg; let sids;
  return (t, slug, state) => {
    const pr = t.result?.pr ?? t.draft_pr ?? t.pr;
    if (pr != null && prMerged(slug, pr, view)) return `PR #${pr} merged`;
    if (!runningHere(t) && !t.base_fix) return null;
    reg ??= readRegistry();
    if (!Array.isArray(reg?.live)) return null;
    sids ??= new Set(reg.live.map((a) => a.sessionId));
    const fresh = !!state && logFresh(state, t.key);
    if (workerLive(t, sids, fresh) === false) return 'no live session';
    const a = !fresh && t.session_id ? reg.live.find((x) => x.sessionId === t.session_id) : null;
    return a?.pid && !alive(Number(a.pid)) ? `session pid ${a.pid} exited` : null;
  };
}

// How long the install waits on Stage 7 sessions: once any one repo's passes have waited WAIT_PASSES
// times, or WAIT_MERGES merges are pending, it installs with them running.
export const WAIT_PASSES = 2;
export const WAIT_MERGES = 3;
// The wait on Stage 7 sessions, carried in release.json as {since, base, merges, passes: {<repo>: n}}
// while main stays uninstalled behind them; it starts again once the installed commit moves.
// -> {over, next}: `over` once it has waited past the bound, `next` the record with this pass counted.
export function stage7Wait(prev, { base, merges, at, slug = selfSlug() }) {
  const was = prev?.base === base ? prev : null;
  const passes = { ...(was?.passes ?? {}) };
  const over = Math.max(0, ...Object.values(passes)) >= WAIT_PASSES || merges >= WAIT_MERGES;
  passes[slug] = (passes[slug] ?? 0) + 1;
  return { over, next: { since: was?.since ?? at.toISOString(), base, merges, passes } };
}
const minutesText = (ms) => (ms >= 3600e3 ? `${Math.floor(ms / 3600e3)}h ${Math.round((ms % 3600e3) / 60e3)}m` : `${Math.round(ms / 60e3)}m`);
const waitedText = (w, at) =>
  `waited ${minutesText(Math.max(0, at - Date.parse(w.since)))} over ${Math.max(0, ...Object.values(w.passes))} pass(es), ${w.merges} merge(s) pending`;

// The notification for main's failed check, which release.json gives to the repo whose pass first saw
// it fail. That repo returns it from every pass while origin/main is still at that commit, whatever
// else the pass did (the lock held elsewhere, a fetch or check read failing, a window open), so
// whoever sends the pass's pushes keeps its key, sends it once, and tries again when sending failed. The
// key names the spell's first failed head (`spell`): a later head that fails with no pass between keeps it.
export function releasePush({ dir = maintDir(), src = releaseSource() } = {}) {
  const n = seenRelease(dir).notified;
  if (!n?.text || n.by !== selfSlug()) return [];
  const { failed } = releaseState({ dir, src });
  return failed ? [{ key: `release-failed-${failed.spell ?? failed.sha}`, text: failed.text }] : [];
}

// origin/main's head in the checkout the release fetches (releaseSource), and release.json's notice of
// main's failed check while origin/main is still at the commit it names: { head, failed }, each null
// where there is none. The Health screen's desk row reads it as releasePush does.
export function releaseState({ dir = maintDir(), src = releaseSource() } = {}) {
  const r = src && existsSync(src) ? run('git', ['-C', src, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/main']) : null;
  const head = r?.ok && r.out ? r.out : null;
  const n = seenRelease(dir).notified;
  return { head, failed: n?.sha && head === n.sha ? { ...n } : null };
}

// One step of the auto-release. `view(n, fields, repo)` is a pass's read of a PR it asks about every time
// (pass.mjs keptPr); null reads each live. -> {lines}
export async function autoRelease({ dir = maintDir(), at = now(), selfQueue = null, selfView = null, src = releaseSource(), view = null } = {}) {
  const none = { lines: [] };
  if (!src || !existsSync(src)) return none;
  mkdirSync(dir, { recursive: true });
  const lock = await takeBorrowLock({ dir, name: 'release.lock.d', waitMs: 0 });
  if (!lock.ok) return { lines: [`release: skipped, another pass is checking or installing desk-skills (${lock.why})`] };
  try {
    const s = readRelease(dir);
    const save = () => writeRelease(dir, s);
    const lines = [];
    const git = (...a) => run('git', ['-C', src, ...a], { timeout: FETCH_TIMEOUT_MS });
    const since = at - Date.parse(s.fetched_at ?? '');
    if (!(since >= 0 && since < FETCH_EVERY_MS)) {
      const f = git('fetch', '-q', 'origin', 'main');
      if (!f.ok) return { lines: [`release: git fetch failed in ${src}: ${said(f)}; tried again next pass`] };
      s.fetched_at = at.toISOString();
      save();
      rerunTimedOut({ dir, src, s, save, at, lines });
    }
    const head = git('rev-parse', '--verify', '-q', 'refs/remotes/origin/main').out;
    const base = readInstalled()?.commit ?? git('rev-parse', 'HEAD').out;
    // macos_wait says macOS holds the release; a pass that finds something else holding it, or nothing
    // to release, drops it.
    const endMacosWait = () => { if (s.macos_wait) { delete s.macos_wait; save(); } };
    if (!head) return { lines };
    // Installed at or past origin/main (local commits on main): nothing to release.
    if (head === base || git('merge-base', '--is-ancestor', head, base).ok) { endMacosWait(); return { lines }; }
    // A reason is recorded, and said, once per commit.
    const blocked = (why, sha = head) => {
      if (s.blocked?.sha === sha && s.blocked.why === why) return { lines };
      s.blocked = { sha, why };
      save();
      record(dir, at, `release: ${short(sha)} not installed: ${why}`);
      lines.push(`release: desk-skills main ${short(sha)} not installed: ${why}`);
      return { lines };
    };
    if (!git('merge-base', '--is-ancestor', base, head).ok) {
      endMacosWait();
      return blocked(`the installed commit ${short(base)} is not on origin/main, so it was not replaced; run /desk-update`);
    }

    // The macOS lane's runs, read once this step; `near`, the commits not installed, whose runs may have
    // tested an older one.
    const memo = { runs: {}, seen: { ...(s.macos_runs ?? {}) }, near: new Set(git('rev-list', `${base}..${head}`).out.split('\n').filter(Boolean)) };
    const c = checkOnce(src, head, memo);
    if (c.error) {
      lines.push(`release: desk-skills main ${short(head)} is ahead of the installed ${short(base)}; waiting, main's ${RELEASE_CHECK} check could not be read (${c.error})`);
      return { lines };
    }
    // A head that has not passed leaves the newest commit before it that has, if any, to install.
    let to = head;
    let why = '';
    // A check re-run to green on the head it notified a failure for ends that notice, before any wait
    // or pin below can keep the head uninstalled: releaseState, and the Health screen's desk row, read
    // it as main's check having failed.
    if (c.state === 'success' && s.notified?.sha === head) {
      delete s.notified;
      save();
    }
    if (c.state !== 'success') {
      const failed = c.state === 'failure';
      const p = newestPassed(git, src, base, head, memo);
      if (failed) {
        const text = `desk-skills main's ${RELEASE_CHECK} check failed (${c.word}) on ${short(head)}, so it was not installed` +
          (p.sha ? `; ${short(p.sha)}, the newest commit before it whose check passed, is installed in its place when nothing blocks it` : `: the installed version stays at ${short(base)}`);
        lines.push(`release: ${text}`);
        if (s.notified?.sha !== head) {
          // A head that fails while main's check has not passed since the last one notified continues
          // that spell, and keeps its push key (`spell`), so the person is not told again.
          const n = s.notified;
          // A check it could not read (p.error) continues the spell only at or below the notified head, where
          // every newer one was read; above it a pass may be hidden, so a new spell starts rather than staying silent.
          const spell = n?.sha && git('merge-base', '--is-ancestor', n.sha, head).ok && !git('merge-base', '--is-ancestor', n.sha, base).ok
            && (p.error ? git('merge-base', '--is-ancestor', p.at, n.sha).ok : !p.sha || git('merge-base', '--is-ancestor', p.sha, n.sha).ok)
            ? (n.spell ?? n.sha) : head;
          s.notified = { sha: head, spell, by: selfSlug(), text };
          save();
          record(dir, at, `release: ${text}`);
        }
      }
      const waiting = `release: desk-skills main ${short(head)} is ahead of the installed ${short(base)}; waiting for main's ${RELEASE_CHECK} check on it (${c.word})`;
      if (p.error) {
        lines.push(`${failed ? `release: desk-skills main ${short(head)} is ahead of the installed ${short(base)}` : waiting}; main's ${RELEASE_CHECK} check on the earlier ${short(p.at)} could not be read (${p.error}), so no earlier commit was installed`);
        return { lines };
      }
      if (!p.sha) {
        // No commit to put to the macOS lane: main's check holds the release, not macOS.
        endMacosWait();
        if (!failed) lines.push(`${waiting}, and no commit since the installed one passed it, so the installed version stays at ${short(base)}`);
        await unblock({ dir, git, src, base, head, to: null, memo, s, save, at, lines });
        return { lines };
      }
      to = p.sha;
      why = `; main's head ${short(head)} was not installed: its ${RELEASE_CHECK} check ${failed ? 'failed' : c.word === 'cancelled' ? 'was cancelled, and is read again next pass' : 'is still running'} (${c.word})`;
    }
    // Only a commit the macOS lane passed is installed: the newest one from `to` down that it has.
    const m = newestMacos(git, src, base, to, memo);
    if (JSON.stringify(memo.seen) !== JSON.stringify(s.macos_runs ?? {})) { s.macos_runs = memo.seen; save(); }
    const ahead = `release: desk-skills main ${short(head)} is ahead of the installed ${short(base)}`;
    if (m.error) {
      lines.push(`${ahead}; waiting, ${m.error}, so nothing was installed`);
      return { lines };
    }
    if (!m.sha) {
      // A run with a shard that timed out or failed is the lane failing, named with that shard.
      const after = git('rev-list', '--first-parent', '--reverse', `${base}..${head}`).out.split('\n').filter(Boolean);
      const faults = { ...(s.macos_faults ?? {}) };
      const f = macosFault(src, new Set(after), faults);
      const failed = f && !f.error ? `the macOS lane failed: ${macosFaultText(f)}, and it has` : f?.error ? `its last failure could not be read (${f.error}); the macOS lane has` : 'the macOS lane has';
      const was = s.macos_wait?.base === base ? s.macos_wait : null;
      // Behind main since the first commit main has past the installed one.
      const firstAt = was ? null : Date.parse(git('log', '-1', '--format=%cI', after[0] ?? head).out.trim());
      const wait = { base, head, since: was?.since ?? new Date(firstAt || at).toISOString(), fault: f?.error ? was?.fault ?? null : f };
      if (f && !f.error && was?.fault?.run !== f.run) record(dir, at, `release: ${short(head)} not installed: the macOS lane failed: ${macosFaultText(f)}`);
      if (JSON.stringify(faults) !== JSON.stringify(s.macos_faults ?? {}) || JSON.stringify(wait) !== JSON.stringify(s.macos_wait ?? null)) { s.macos_faults = faults; s.macos_wait = wait; save(); }
      lines.push(`${ahead}; waiting on macOS: ${failed} passed no commit since the installed one${to !== head ? ` up to ${short(to)}, the newest whose ${RELEASE_CHECK} check passed` : ''}, so the installed version stays at ${short(base)}`);
      dispatchStalled({ dir, src, base, to, wait, memo, s, save, at, ahead, lines });
      await unblock({ dir, git, src, base, head, to, memo, s, save, at, lines });
      return { lines };
    }
    // The lane passed a commit to install, so whatever holds it from here is not macOS.
    endMacosWait();
    // A commit both passed ends any stall; a newer one the lane passed whose tests run was cancelled is
    // re-run, to install next.
    if (s.stall) { delete s.stall; save(); }
    if (m.sha !== head && !rerunOnce({ dir, git, src, base, head, above: m.sha, memo, s, at, lines }).error) save();
    if (m.sha !== to) {
      why += `${to === head ? `; main's head ${short(head)} was not installed` : `; nor was ${short(to)}`}: the macOS lane has not passed it, and ${short(m.sha)} is the newest commit it has passed`;
      to = m.sha;
    }
    // A release the release watch rolled back keeps the previous one pinned until main carries the revert.
    const watch = await releaseWatch();
    const pinned = watch.pinBlocks({ dir, src, to, view });
    if (pinned) return blocked(pinned, to);

    const gone = stage7Gone(view);
    const ignored = [];
    const o = othersRunning(selfQueue, {
      self: true, selfView, rows: stage7Rows,
      where: (t, slug, state) => {
        if (!atStage7(t) && !awaitingStage7(t)) return false;
        const why = gone(t, slug, state);
        if (why) ignored.push(`${slug} ${t.key} (${why})`);
        return !why;
      },
      label: (t) => (runningHere(t) || t.base_fix ? ' at Stage 7' : ' waiting on its Stage 7 session'),
    });
    const pushing = [...o.running, ...o.unreadable];
    const notWaited = ignored.length ? `; not waited on, as nothing of theirs can still push: ${ignored.join(', ')}` : '';
    let past = notWaited;
    if (pushing.length) {
      const w = stage7Wait(s.waiting, { base, merges: pendingMerges(src, base, to, FETCH_TIMEOUT_MS), at });
      if (!w.over) {
        s.waiting = w.next;
        save();
        lines.push(`release: desk-skills main ${short(to)} passed its ${RELEASE_CHECK} check${why}; waiting to install it for ${pushing.join(', ')} (${waitedText(w.next, at)}; installs anyway past ${WAIT_PASSES} passes or ${WAIT_MERGES} pending merges)${notWaited}`);
        return { lines };
      }
      // `current` moves under the session: the scripts it has running keep their release folder (runBin),
      // which install.sh's record step holds from pruning while the release watch may roll back to it,
      // and its next call to the bin runs the new release.
      past += `; installed past the Stage 7 wait (${waitedText(w.next, at)}) with ${pushing.join(', ')} running: the scripts it has running stay on their release, and its next call to the bin runs this one`;
    }

    // The workers still running here pick the new bin up on their next call to it.
    const live = othersRunning(selfQueue, { self: true, selfView }).running;
    const u = updateDesk(src, { to });
    // A failed install keeps the wait, so the next pass is still past the bound and tries again.
    if (!u.ok) return blocked(u.why, to);
    delete s.blocked;
    delete s.waiting;
    delete s.stall;
    save();
    // install.sh's record step wrote the release watch's row for this move (installed.mjs).
    // A driver install.sh restarted logs "merge driver exited 143" (its SIGTERM), which is not a crash.
    const restarted = u.restarted?.length ? `; merge driver restarted on the new code, so its log's "merge driver exited 143" is this restart: ${u.restarted.join(', ')}` : '';
    const reach = `${past}${live.length ? `; running workers that pick it up on their next call: ${live.join(', ')}` : ''}${restarted}`;
    record(dir, at, `release: desk-skills ${short(base)} -> ${short(u.new)} (${u.merges} merge(s) to main), main's ${RELEASE_CHECK} check passed: pulled fast-forward and installed${why}${reach}`);
    lines.push(`release: desk-skills ${short(base)} -> ${short(u.new)} (${u.merges} merge(s) to main) installed, main's ${RELEASE_CHECK} check passed on it${why}${reach}`);
    return { lines };
  } finally { lock.release(); }
}

// The release watch (release-watch.mjs), loaded when first used: it reads the per-ticket rows, whose
// modules import this one.
const releaseWatch = () => import('./release-watch.mjs');
// The longest a check runs before run-for.mjs stops it: the rows it had read are kept, so the next one
// has less to read.
const RELEASE_CHECK_MS = 60 * 60 * 1000;
export const releaseCheckLog = (dir) => join(dir, 'release-check.log');
// Starts the release watch's check (`release-check` below) in the background and does not wait for it: it
// reads every repo's worker logs, which takes minutes, and a pass starts no worker until its own steps are
// done. What it finds goes to its log; a rollback raises its needs-you item itself. -> the report's line
function startReleaseCheck(dir) {
  const log = releaseCheckLog(dir);
  const failed = (why) => `release watch: the check could not be started (${why}); tried again next pass`;
  let fd = null;
  try {
    fd = openSync(log, 'a');
    const self = fileURLToPath(import.meta.url);
    const at = stamp(now()); // Never later than the check's own first line (promises.mjs release-watch-check).
    const child = spawn(process.execPath, [join(dirname(self), 'run-for.mjs'), String(RELEASE_CHECK_MS), '--', process.execPath, self, 'release-check'],
      { env: { ...process.env, DESK_MAINT_DIR: dir }, detached: true, stdio: ['ignore', fd, fd] });
    child.on('error', () => { /* no pid: said below */ });
    child.unref();
    return child.pid ? `release watch: checking the releases not yet judged in the background (pid ${child.pid}; ${log}), started ${at}` : failed('no process');
  } catch (e) { return failed(e.message); } finally { if (fd != null) closeSync(fd); }
}
// The background check itself. It waits for an install in progress, up to the longest one runs.
async function releaseCheckRun() {
  console.log(`== ${stamp(now())} release check`);
  const { lines } = (await releaseWatch()).watchRelease({ dir: maintDir(), src: releaseSource(), at: now(), clock: () => +now(), waitMs: UPDATE_TIMEOUT_MS });
  for (const l of lines) console.log(l);
}
// Why the release watch's pin holds an install of origin/main, or null. Fetched only while a pin is set.
function pinHolds(watch, dir, src = releaseSource()) {
  if (!watch.readWatch(dir).pinned || !src || !existsSync(src)) return null;
  const git = (...a) => run('git', ['-C', src, ...a], { timeout: FETCH_TIMEOUT_MS });
  git('fetch', '-q', 'origin', 'main');
  return watch.pinBlocks({ dir, src, to: git('rev-parse', '--verify', '-q', 'refs/remotes/origin/main').out || 'HEAD' });
}

// ---- one step ----------------------------------------------------------------------------------
// The window's step, then, while no window is open, the auto-release's, and the release watch's check
// started where one is due.
// -> {hold, lines, push}: hold is true while the window holds every new spawn.
export async function maintenance(opts = {}) {
  const dir = opts.dir ?? maintDir();
  const at = opts.at ?? now();
  const m = await windowStep({ ...opts, dir, at });
  const lines = [...m.lines];
  if (!m.hold && !HOLDING.includes(readState(dir)?.phase)) {
    lines.push(...(await autoRelease({ dir, at, selfQueue: opts.selfQueue ?? null, selfView: opts.selfView ?? null, view: opts.view ?? null })).lines);
    if ((await releaseWatch()).checkDue({ dir, src: releaseSource(), at })) lines.push(startReleaseCheck(dir));
  }
  // The release watch's last rollback is pushed too, where §3b Push notification allows.
  return { ...m, lines, push: [...releasePush({ dir }), ...(await releaseWatch()).rollbackPush({ dir, self: selfSlug() })] };
}

// Moves the window on as far as it can this pass. `running` is this repo's running tickets; `stop(t)`
// stops one with its session kept and queues it to resume ({ok, pid} | {ok: false, why}).
async function windowStep({ dir = maintDir(), running = [], stop = () => ({ ok: false, why: 'no way to stop a worker here' }), selfQueue = null, at = now() } = {}) {
  const w = parseWindow(E.configValue('maintenance-window'));
  const isOpen = (x) => !!x && HOLDING.includes(x.phase);
  let s = readState(dir);
  let week = null;
  if (!isOpen(s)) {
    if (w.off) return { hold: false, lines: [] };
    if (w.bad) return { hold: false, lines: [`maintenance: ${w.bad}; no window runs until it is fixed`] };
    const start = windowStart(w, at);
    week = start.toISOString();
    if (s?.week === week) return { hold: false, lines: [] };
    if (at - start > START_WITHIN_H * 3600 * 1000) {
      writeState(dir, { week, phase: 'missed', notes: keptNotes(s) });
      record(dir, at, `window ${w.text} at ${stamp(start)} missed: no pass ran within ${START_WITHIN_H} hours of it; next week's runs as usual`);
      return { hold: false, lines: [`maintenance: this week's window (${w.text}) was missed, no pass ran within ${START_WITHIN_H} hours of it`] };
    }
  }

  mkdirSync(dir, { recursive: true });
  const lock = await takeBorrowLock({ dir, name: 'maintenance.lock.d', waitMs: 0 });
  // Busy is another pass opening or moving the window; a lock that cannot be made holds nothing new.
  if (!lock.ok) return { hold: isOpen(readState(dir)) || (week != null && / is held by /.test(lock.why)), lines: [`maintenance: the window lock was not taken (${lock.why})`] };
  try {
    s = readState(dir);
    if (!isOpen(s)) {
      if (week == null || s?.week === week) return { hold: false, lines: [] };
      // The pass that opens the window only drains: nothing new starts on it.
      s = { week, phase: 'draining', since: at.toISOString(), window: w.text, notes: keptNotes(s) };
      writeState(dir, s);
      record(dir, at, `window ${w.text} opened: draining, no new workers in any repo`);
      return { hold: true, lines: [drainLine(s, running, drainLimit(E.configValue('maintenance-drain')).minutes, at)] };
    }
    return step(s, { dir, at, running, stop, selfQueue, watch: await releaseWatch() });
  } finally { lock.release(); }
}

function drainLine(s, running, limit, at) {
  const left = Math.max(0, limit - Math.floor((at - new Date(s.since)) / 60000));
  return `maintenance: draining since ${stamp(new Date(s.since))} (window ${s.window}): no new workers; ` +
    (running.length ? `${running.length} running (${running.map((t) => t.key).join(', ')}), stopped at the ${limit} min limit, ${left} min from now` : 'none running here');
}

function step(s, { dir, at, running, stop, selfQueue, watch }) {
  const lines = [];
  const save = (patch) => { Object.assign(s, patch); writeState(dir, s); };
  const log = (text) => record(dir, at, text);
  const note = (text) => save({ notes: [...(s.notes ?? []), { at: at.toISOString(), text }] });
  const finish = (line) => { save({ phase: 'done', done_at: at.toISOString() }); log(`window done: ${line}`); lines.push(`maintenance: ${line}; spawning resumes`); return { hold: false, lines }; };

  if (s.phase === 'draining') {
    const limit = drainLimit(E.configValue('maintenance-drain'));
    if (limit.bad) lines.push(`maintenance: ${limit.bad}`);
    const since = new Date(s.since);
    const mins = Math.floor((at - since) / 60000);
    if (running.length && at - since >= limit.minutes * 60000) {
      const stopped = []; const left = [];
      for (const t of running) {
        const r = stop(t);
        if (r.ok) stopped.push(`${t.key}${r.pid ? ` (pid ${r.pid})` : ''}`);
        else left.push(`${t.key} (${r.why})`);
      }
      if (stopped.length) {
        log(`drained for ${mins} min, the ${limit.minutes} min limit: stopped ${stopped.join(', ')}, sessions kept; each resumes after the window`);
        lines.push(`maintenance: drained for ${mins} min, the ${limit.minutes} min limit: stopped ${stopped.join(', ')}, each with its session kept, to resume after the window`);
      }
      if (left.length) {
        lines.push(`maintenance: draining, but could not stop ${left.join(', ')}: stop it by hand, or the window waits`);
        return { hold: true, lines };
      }
    } else if (running.length) {
      lines.push(drainLine(s, running, limit.minutes, at));
      return { hold: true, lines };
    }
    const others = othersRunning(selfQueue).running;
    const until = new Date(since.getTime() + (limit.minutes + DRAIN_OTHERS_MIN) * 60000);
    if (others.length && at < until) {
      lines.push(`maintenance: draining since ${stamp(since)} (window ${s.window}): none running here; waiting on ${others.length} worker(s) in other repos (${others.join(', ')}) until ${stamp(until)}`);
      return { hold: true, lines };
    }
    log(others.length ? `drained here; still running in other repos after ${mins} min: ${others.join(', ')}` : 'drained: no worker running');
    save({ phase: 'updating' });
  }

  if (s.phase === 'updating') {
    // The auto-release's lock, which a rollback takes too, so the update never interleaves with one.
    // Held: the window waits a pass. One that cannot be made at all holds nothing, so the update runs.
    const rl = tryBorrowLock({ dir, name: 'release.lock.d' });
    if (!rl.ok && rl.held) {
      lines.push(`maintenance: waiting to update desk-skills: a rollback or install holds its lock (pid ${rl.holder ?? '?'})`);
      return { hold: true, lines };
    }
    try {
      // A release the release watch rolled back keeps the previous one pinned here too: the window
      // skips the update and still runs its reboot check.
      const held = pinHolds(watch, dir);
      if (held) {
        log(`update skipped: ${held}`);
        lines.push(`maintenance: desk-skills not updated: ${held}`);
        save({ phase: 'checking' });
      } else {
        // install.sh's record step writes the release watch's row for the move (installed.mjs).
        const u = updateDesk();
        if (!u.ok) {
          log(`update failed: ${u.why}${u.old ? ` (installed version stays at ${short(u.old)})` : ''}`);
          note(`desk-skills update failed in the maintenance window, so the computer was not restarted: ${u.why}`);
          return finish(`desk-skills update failed (${u.why}), so no restart`);
        }
        log(`update: desk-skills ${short(u.from)} -> ${short(u.new)} (${u.merges} merge(s) to main), pulled fast-forward and installed`);
        lines.push(`maintenance: desk-skills updated ${short(u.from)} -> ${short(u.new)} (${u.merges} merge(s) to main) and installed`);
        save({ phase: 'checking', update: { old: u.old, new: u.new, merges: u.merges } });
      }
    } finally { rl.release?.(); }
  }

  if (s.phase === 'checking') {
    const c = rebootCheck({ selfQueue });
    log(`reboot check: ${c.summary ?? 'no summary'}${c.blockers.length ? `; blockers: ${c.blockers.join('; ')}` : '; no blocker'}`);
    save({ phase: 'reboot', check: c });
  }

  if (s.phase === 'reboot') {
    const perm = E.permissionOrUnset('machine-reboot') ?? 'ask';
    const key = E.permissionKey('machine-reboot');
    const c = s.check ?? { blockers: [] };
    if (perm === 'yes' && !c.blockers.length) {
      save({ phase: 'rebooting', restart_at: at.toISOString() });
      const r = restart();
      if (!r.ok) {
        log(`restart failed: ${said(r)}`);
        note(`not restarted: the restart command failed in the maintenance window (${said(r)})`);
        return finish('the restart command failed');
      }
      log('restarting the computer');
      lines.push(`maintenance: restarting the computer (config §3 ${key} is "yes", the reboot check found no blocker); work resumes after login`);
      return { hold: true, lines };
    }
    // FileVault stops only a restart nobody is there for: alone, the computer is ready for one a person makes.
    const others = c.blockers.filter((b) => b !== c.loginWait);
    if (perm === 'yes' && c.loginWait && !others.length) {
      note(`ready to reboot: the maintenance window drained, updated desk-skills and found no other blocker, but did not restart itself because ${c.loginWait}. Restart when it suits you, then log in`);
      return finish(`not restarted: ${c.loginWait}; "ready to reboot" is in the next check-in`);
    }
    if (perm === 'yes') {
      note(`not restarted: config §3 ${key} is "yes", but the reboot check found ${c.blockers.join('; ')}`);
      return finish(`not restarted: ${c.blockers.join('; ')}`);
    }
    if (perm === 'ask') {
      note(others.length
        ? `not ready to reboot: the maintenance window drained and updated desk-skills, but the reboot check found ${others.join('; ')}. Config §3 ${key} is "ask"`
        : `ready to reboot: the maintenance window drained, updated desk-skills and found no blocker. Config §3 ${key} is "ask", so it did not restart: restart when it suits you${c.loginWait ? `, then log in (${c.loginWait})` : ''}`);
      return finish(`config §3 ${key} is "ask", so no restart: "${others.length ? 'not ready to reboot' : 'ready to reboot'}" is in the next check-in`);
    }
    return finish(`config §3 ${key} is "${perm}", so no restart`);
  }

  if (s.phase === 'rebooting') {
    const asked = Date.parse(s.restart_at);
    if (bootMs() > asked) {
      return finish(`restarted at ${stamp(new Date(bootMs()))}`);
    }
    if (at - asked > RESTART_GRACE_MS) {
      note(`the maintenance window asked the computer to restart at ${s.restart_at}, and it did not`);
      return finish('the computer did not restart');
    }
    lines.push(`maintenance: restarting the computer, asked at ${s.restart_at}`);
    return { hold: true, lines };
  }
  return { hold: false, lines };
}

// ---- CLI -----------------------------------------------------------------------------------------
const fail = (e) => { console.error(`maintenance: ${e.message}`); process.exit(1); };
// Not awaited, here and below: the release watch's imports reach back into this module, which must finish
// loading first.
// Outside a pass (an idle batch): this repo's running workers are stopped through the session
// registry and queued to resume, as a pass does.
function stepAlone() {
  const qf = E.queueFile();
  let q = null;
  try { q = readSettled(qf); } catch { /* no queue: nothing running */ }
  const running = runningWorkers(q);
  let live;
  const stop = (t) => {
    if (live === undefined) live = readWorkers().live;
    return stopForWindow(t, {
      live,
      kill: (pid) => spawnSync('kill', [String(pid)]),
      setQueue: (key, fields) => { const r = run('node', [join(E.runBin(), 'queue.mjs'), 'set', key, ...fields]); return { ok: r.ok, why: lastLine(r.out) }; },
      setBaseFix: () => { const r = run('node', [join(E.runBin(), 'queue.mjs'), 'set-batch', `base_fix=${JSON.stringify({ ...q.base_fix, resume: 'maintenance' })}`]); return { ok: r.ok, why: lastLine(r.out) }; },
    });
  };
  maintenance({ running, stop, selfQueue: qf }).then((r) => console.log(JSON.stringify(r)), fail);
}
// What each subcommand runs.
export const SUBCOMMANDS = {
  step: stepAlone,
  'release-check': () => { releaseCheckRun().catch(fail); },
  'macos-warning': () => { const w = macosWarning(process.argv[3] ?? process.cwd()); if (w) console.log(w); },
};
if (isMain(import.meta.url, process.argv[1])) {
  const cmd = process.argv[2];
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) {
    console.error('usage: maintenance.mjs step | release-check | macos-warning [<checkout>]');
    process.exit(2);
  }
  SUBCOMMANDS[cmd]();
}
