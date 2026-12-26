#!/usr/bin/env node
// A red base: the branch the merge driver merges into, whose latest completed run of a §4 Required
// check failed. The driver reads it once per loop (`check`) and merges nothing into a red base but its
// repair ticket's PR; the pass reads the record the driver keeps and reports it once for the batch, and
// starts the repair ticket where config allows (pass.mjs).
//
//   base-red.mjs check --branch <name> [--repo <owner/name>] [--state <dir>] [--by <merger>] [--cache <file>] [--keys <k1,k2,…>]
//       one JSON line, { state: red | green | unknown | no_ci | unread | none, checks?, why?, line? }, exit 0. It
//       keeps <state>/base-red.json while the base is red, and while it reads unknown with that record
//       current (keptRed: the record's red stands, and the driver holds, until a completed run reads
//       green), removes it once it is green, unknown with no current record (the driver merges as before)
//       or nothing is required, and leaves it as it
//       was only when the base could not be read. So a red spell ends with the driver's hold, and the
//       next red is a spell of its own with its own since. A feature base (checksFor) is read by §4
//       Base checks where that row names any, and reads no_ci where its tip has had no run of them, and no
//       push run waiting to start, for NO_CI_MS (noCi), kept in <state>/base-no-ci.json for needs-you's one item until a read is not. With
//       --cache, the commits and the completed check runs it read are kept in <file> for the next loop
//       (cachedRead, read-cache.mjs), and the reads that cannot be kept go with the ETag of their last
//       answer, so one that has not changed is a 304 the rate limit does not count (condGet). With --keys (the ticket keys of the PRs the driver may merge), a red
//       answer names in `repairs` those of them that are a repair of this base, any spell's: the pass admits
//       no second repair while one is open, so an earlier spell's repair is the one merge a later red lets in.
//       It names too the ticket of an open PR the pass follows for this spell (<state>/base-red-follow.json).
//
// The record, <state>/base-red.json:
//   { branch, sha, checks: [{ name, sha, url, files?, jobs?, lines? }], merges: [{ pr, ticket, sha, at }], repair_key, since, at, no_work? }
// A check's `jobs` are the other jobs of its failed run that failed: for a summary check, the jobs under it.
// `no_work`, where present, is the passes of a red check that tested nothing (baseState), so it stays red.
// `merges` are the last MERGES_SHOWN merges the merge log holds for the repo by `--by` since the driver last
// read the base's tip green (<state>/base-green.json, written on each such read), newest first, and `since`
// when this red spell was first read. `repair_key` is this spell's own repair ticket (desk-env baseRedKey),
// so no two spells share one.
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cutText } from './cut-text.mjs';
import * as E from './desk-env.mjs';
import { runsState, FAILED, allCompleted, redOrCancelled } from './failure-class.mjs';
import { readLog } from './merge-log.mjs';
import { originIs, lsRemoteTip } from './remote-git.mjs';
import {
  ETAG_MS,
  RUNS_JQ as CHECK_RUNS_JQ,
  condGet,
  ghRun,
  openCache,
  unlessFailed,
  unreadFailure,
} from './read-cache.mjs';
import { stepFailed, runnerFault, OFFLINE_FILE } from './gate.mjs';
import { runIdFrom } from './evidence.mjs';

export const FILE = 'base-red.json';
// How many of the base's newest first-parent commits are read for a check's latest completed run.
export const WALK = 5;
export const MERGES_SHOWN = 3;
export const baseRedPath = (state) => join(state, FILE);
// When the driver last read its base green, { branch, at, sha } (sha the tip it read), kept beside the record so a red spell names
// only the merges made since (lastMerges `after`).
export const GREEN_FILE = 'base-green.json';
export function readGreen(state, branch) {
  return readGreenRec(state, branch)?.at ?? null;
}
// The same read whole: { at, sha } (sha null in a record written before it was kept), else null.
export function readGreenRec(state, branch) {
  try {
    const g = JSON.parse(readFileSync(join(state, GREEN_FILE), 'utf8'));
    return g?.branch === branch && typeof g.at === 'string' ? { at: g.at, sha: typeof g.sha === 'string' ? g.sha : null } : null;
  } catch { return null; }
}
// The open PR the pass follows for a red spell whose repair stalled (pass/base-repair-stalled.mjs),
// { repair_key, pr, key }: its ticket `key` is let into the red base as a repair is, for that spell only.
export const FOLLOW_FILE = 'base-red-follow.json';
export function readFollow(state) {
  try { const f = JSON.parse(readFileSync(join(state, FOLLOW_FILE), 'utf8')); return f && typeof f.repair_key === 'string' ? f : null; } catch { return null; }
}

// Whether a passing job's log shows it ran work, for a check the base was red on: a job that tested
// nothing (turbo --affected on a docs-only commit: "No tasks were executed", "Tasks: 0 successful,
// 0 total") passes without exercising the failure, so it does not end the red. `files` are the test
// files the failing run named (failingFiles): one of them in the log is work. -> 'ran' | 'none', and
// 'ran' when the log is unread or shows neither signal, so a repo whose CI logs no task count reads
// as before.
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const TURBO_TOTAL = /Tasks:\s+\d+\s+successful,\s+(\d+)\s+total/g;
export function ranWork(log, files = []) {
  if (typeof log !== 'string' || !log) return 'ran';
  const s = log.replace(ANSI, '');
  if ((files ?? []).some((f) => f && s.includes(f))) return 'ran';
  const totals = [...s.matchAll(TURBO_TOTAL)].map((m) => Number(m[1]));
  if (totals.some((n) => n > 0)) return 'ran';
  return totals.length || /No tasks were executed as part of this run/.test(s) ? 'none' : 'ran';
}
// The test files a failing job's log names on its FAIL lines (Jest, Vitest), for ranWork.
const TEST_FILE = /([\w.@-]+\.(?:spec|test)\.[cm]?[jt]sx?)\b/g;
export function failingFiles(log) {
  if (typeof log !== 'string') return [];
  const out = new Set();
  for (const line of log.replace(ANSI, '').split('\n')) if (/\bFAIL\b/.test(line)) for (const m of line.matchAll(TEST_FILE)) out.add(m[1]);
  return [...out];
}
// The FAIL lines themselves, for the person: at most FAIL_LINES of them, each without the log's timestamp.
export const FAIL_LINES = 3;
const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/;
export function failingLines(log) {
  if (typeof log !== 'string') return [];
  const out = [];
  for (const line of log.replace(ANSI, '').split('\n')) {
    const l = line.replace(STAMP, '').trim();
    if (/\bFAIL\b/.test(l) && TEST_FILE.test(l) && !out.includes(l)) out.push(cutText(l, 240));
    TEST_FILE.lastIndex = 0;
    if (out.length >= FAIL_LINES) break;
  }
  return out;
}
const short = (sha) => String(sha ?? '?').slice(0, 12);

export function readBaseRed(state) {
  try { const r = JSON.parse(readFileSync(baseRedPath(state), 'utf8')); return r && typeof r === 'object' && Array.isArray(r.checks) ? r : null; } catch { return null; }
}
// A running driver rewrites the record every loop it reads the base red, so one older than this was
// left by a driver that has stopped, and says nothing about the base now.
export const STALE_MS = 30 * 60 * 1000;
// The record while it is current: written within STALE_MS of `now`, and for `branch` where one is given
// (the base this batch merges into now). Else null, as for no record.
const live = (r, { branch = null, now = Date.now() } = {}) => {
  if (!r || (branch != null && r.branch !== branch)) return null;
  const at = Date.parse(r.at);
  return Number.isFinite(at) && now - at <= STALE_MS ? r : null;
};
export const liveBaseRed = (state, o) => live(readBaseRed(state), o);

// The driver's record checked against the base as it reads now: a pass that trusts the record alone
// reports a base red that a gate has turned green since the driver's last loop. `now` is baseState's
// answer for the record's branch, read by the pass itself (readBaseNow). -> null where it reads green or
// no_ci, states the driver removes its record on; else the record: red, unknown (no completed run of a
// check yet, as while main's runs are still going: the red read stands until a completed run reads green,
// as the driver keeps it, keptRed), unread, no read, or none (no check the pass can read the base by, so
// nothing it read contradicts the driver's).
const CLEARS = new Set(['green', 'no_ci']);
export const redNow = (rec, now) => (rec && !CLEARS.has(now?.state) ? rec : null);
// The driver's own read `s` of `branch` with its current record `was` kept through an unknown read: an
// unknown is no completed run of a check yet, which says nothing against the red the record read, so the
// spell, its hold and its repair go on until a completed run reads green. -> the red state the record
// holds, `kept` the unknown's why; else `s` as read (a record gone stale, STALE_MS, says nothing now).
export const keptRed = (was, s, { branch, now = Date.now() }) => {
  const rec = s?.state === 'unknown' ? live(was, { branch, now }) : null;
  return rec ? { state: 'red', sha: rec.sha, checks: rec.checks, kept: s.why ?? null, ...(rec.no_work?.length ? { no_work: rec.no_work } : {}) } : s;
};
// baseState for `branch` as the pass reads it before it reports a red base: by the checks the driver reads
// it by (configChecks, unless `checks` is given), through conditional reads kept in `cache` (condGet's
// ETags: an unchanged answer is a 304, a changed one is read in full, so no answer is older than GitHub's),
// and no list kept by cachedRead, whose red lists outlive a rerun. `was` is the driver's record
// (readBaseRed), so a pass that tested nothing keeps a check red as the driver's own read does.
export function readBaseNow({ repo, branch, checks = configChecks(branch).checks, was = null, cache = null, read = null }) {
  return checks.length ? baseState({ required: checks, branch, read: read ?? ghRead(repo, { cache, branch }), was }) : { state: 'none' };
}

// Where a required check stands on `branch`: each one's newest completed run, read commit by commit down
// the branch's first-parent line from its tip, at most WALK commits. `read` gives
//   tip(branch) / commit(sha) -> { sha, parent } | null, runs(sha) -> [{ name, status, conclusion, url }] | null
// null meaning the read failed. -> { state: 'none' } with nothing required, { state: 'red', sha, checks }
// when any check's newest completed run failed (whatever a later read gives), { state: 'unread', why } when
// a read failed (an API error or limit: the driver holds its merges), { state: 'unknown', why } when every
// read answered but a check has a run in the walk and no completed one, else { state: 'green' }, with
// `tip_pending` when a check's newest completed run is below the tip. A required check with no run at all,
// of any status, on any commit of the walk runs only on PRs (a review gate) or not on pushes, so it is
// left out (`absent` on the answer), and the base reads by the checks that do run there; one with nothing
// else required reads unknown.
// `was` is the red record kept before (readBaseRed): a check it holds red that passes now counts only
// where its job ran work (read.work(w, wasEntry) -> 'ran' | 'none', ranWork; no read.work counts every
// pass), and a completed skipped run of it is no work whatever read.work says. A pass that did nothing is passed over, as a run still going is, and the walk reads on down;
// where it finds no run that counts, the check stays red as `was` had it, and the answer carries
// `no_work`, the passes passed over ({ name, sha, url }). read.files(url), where given, names the test
// files a failing run's log shows, kept on its check as `files` for the next read.work, and read.lines(url)
// its FAIL lines, kept as `lines` for the person (failingLines). read.jobs(url),
// where given, names the other failed jobs of the run, kept on its check as `jobs`.
// A cancelled run is no read of its check, so the walk passes over it. A check `was` holds red whose only
// completed runs in the walk were cancelled stays red as `was` had it: its newest run that was not
// cancelled is below the walk.
export const doneAs = (r, conclusion) => String(r?.status ?? '').toLowerCase() === 'completed' && String(r?.conclusion ?? '').toLowerCase() === conclusion;
const skippedRun = (r) => doneAs(r, 'skipped');
// A check's runs on one commit with only the newest completed pass or failure of them kept: a commit can
// hold more than one (a second push run of its workflow, a second workflow with the same job), and a
// failure a later run passed has not failed the check. Kept as they are where fewer than two are such
// runs, or any of them has no completion time to order them by.
const decisive = (r) => doneAs(r, 'success') || [...FAILED].some((c) => doneAs(r, c));
export function newestDecided(mine) {
  const d = mine.filter(decisive);
  const at = d.map((r) => Date.parse(r?.completed ?? ''));
  if (d.length < 2 || !at.every(Number.isFinite)) return mine;
  const newest = d[at.indexOf(Math.max(...at))];
  return mine.filter((r) => !decisive(r) || r === newest);
}
export function baseState({ required, branch, read, was = null }) {
  if (!required.length) return { state: 'none' };
  const unread = (why) => ({ state: 'unread', why });
  let c = read.tip(branch);
  if (!c) return unread(`the tip of ${branch} could not be read`);
  const tip = c.sha, left = new Set(required), red = [], seen = new Set(), onTip = new Set();
  const wasRed = new Map(was?.branch === branch ? (was.checks ?? []).map((x) => [x.name, x]) : []);
  // `idle`: checks whose every pass from the tip down so far did nothing, so a pass below them stands for the tip.
  const noWork = [], idle = new Set(), cancelledOnly = new Set();
  for (let i = 0; i < WALK && c && left.size; i++) {
    const runs = read.runs(c.sha);
    // A read that fails after a check was found red leaves the base red: that failure stands.
    if (runs == null) { if (red.length) break; return unread(`the check runs on ${branch} at ${short(c.sha)} could not be read`); }
    for (const name of [...left]) {
      const mine = newestDecided(runs.filter((r) => r?.name === name));
      if (mine.length) seen.add(name);
      const st = runsState(mine);
      if (!st) {
        // A skipped job of a check it holds red did nothing, as a pass with no work does.
        const skip = wasRed.has(name) ? mine.find(skippedRun) : null;
        if (skip) { noWork.push({ name, sha: c.sha, url: skip.url ?? null }); if (i === 0) idle.add(name); continue; }
        if (wasRed.has(name) && mine.some((r) => doneAs(r, 'cancelled'))) cancelledOnly.add(name);
        if (i > 0) idle.delete(name);
        continue;
      }
      if (st === 'pass' && wasRed.has(name) && read.work) {
        const run = mine.find((r) => String(r?.conclusion ?? '').toLowerCase() === 'success') ?? mine[0];
        const w = { name, sha: c.sha, url: run?.url ?? null };
        if (read.work(w, wasRed.get(name)) === 'none') { noWork.push(w); if (i === 0) idle.add(name); continue; }
      }
      left.delete(name);
      if (i === 0 || idle.has(name)) onTip.add(name);
      if (st === 'fail') {
        const url = mine.find((r) => FAILED.has(String(r.conclusion ?? '').toLowerCase()))?.url ?? null;
        const prev = wasRed.get(name);
        const files = !read.files ? null : prev && prev.url === url && Array.isArray(prev.files) ? prev.files : read.files(url);
        const jobs = !read.jobs ? null : prev && prev.url === url && Array.isArray(prev.jobs) ? prev.jobs : read.jobs(url);
        const lines = !read.lines ? null : prev && prev.url === url && Array.isArray(prev.lines) ? prev.lines : read.lines(url);
        red.push({ name, sha: c.sha, url, ...(Array.isArray(files) ? { files } : {}), ...(Array.isArray(jobs) ? { jobs } : {}), ...(Array.isArray(lines) && lines.length ? { lines } : {}) });
      }
    }
    if (!left.size || i === WALK - 1) break;
    // A tip read by git ls-remote names no parent: read here, or the walk would end at the tip.
    if (c.parent === undefined) c = read.commit(c.sha);
    if (c && !c.parent) break;
    c = c && read.commit(c.parent);
    if (!c) { if (red.length) break; return unread(`a commit on ${branch} could not be read`); }
  }
  // A check whose only passes in the walk did nothing stays red as it was.
  for (const name of [...left]) if (noWork.some((w) => w.name === name) || cancelledOnly.has(name)) { red.push(wasRed.get(name)); left.delete(name); }
  const idleRed = noWork.filter((w) => red.some((x) => x.name === w.name));
  if (red.length) return { state: 'red', sha: tip, checks: red, ...(idleRed.length ? { no_work: idleRed } : {}) };
  const absent = [...left].filter((n) => !seen.has(n)), pending = [...left].filter((n) => seen.has(n));
  if (pending.length || absent.length === required.length) return { state: 'unknown', why: `no completed run of ${(pending.length ? pending : absent).join(', ')} on the newest ${WALK} commits of ${branch}` };
  const more = absent.length ? { absent } : {};
  // Green from a commit below the tip, a check still going on it, says nothing yet of the newest merges.
  const ran = required.filter((n) => !absent.includes(n));
  return ran.every((n) => onTip.has(n)) ? { state: 'green', ...more } : { state: 'green', tip_pending: true, ...more };
}

// The last merges the merge log holds for `repo` by merger `by`, newest first. The log names no target
// branch, so `by` (the driver merging into this base, merge-driver.sh MERGER) is what keeps out merges
// other batches made into other branches; with no `by`, every merger's. With `after` (when the driver last
// read the base green, readGreen), only the merges made since, the ones that can have turned it red.
export function lastMerges(events, repo, by = null, n = MERGES_SHOWN, after = null) {
  const lc = String(repo).toLowerCase();
  const from = after == null ? NaN : Date.parse(after);
  return events.filter((e) => e.event === 'merged' && String(e.repo).toLowerCase() === lc && (by == null || e.by === by)
    && (!Number.isFinite(from) || Date.parse(e.at) > from)).slice(-n).reverse()
    .map((e) => ({ pr: Number(e.pr), ticket: e.ticket ?? null, sha: e.sha ?? null, at: e.at ?? null }));
}

// A check's `jobs` are every other failed job of its run, which for a summary check are the ones under it,
// so they are said beside the check, never in its place.
const jobWords = (c) => (c.jobs?.length ? `, failed jobs in its run: ${c.jobs.map((j) => `"${j}"`).join(', ')}` : '');
const checkWords = (r) => r.checks.map((c) => `"${c.name}"${c.url ? ` (run ${c.url}${jobWords(c)})` : ` at ${short(c.sha)}${jobWords(c)}`}`).join(', ');
// What each red check failed on: the check, then the failed jobs of its run where they were read.
export const failedOn = (r) => [...new Set((r?.checks ?? []).flatMap((c) => [c.name, ...(c.jobs ?? [])]))];
export const mergeWords = (r) => (r.merges?.length
  ? r.merges.map((m) => `#${m.pr}${m.ticket ? ` (${m.ticket})` : ''}`).join(', ')
  : 'none in the merge log');
// The driver's log line for a red base.
export const holdLine = (r) => `HOLDING on red ${r.branch}: required check ${checkWords(r)} failed on its latest run there, so no PR merges into it but its repair ${r.repair_key}'s; the last merges desk made: ${mergeWords(r)}`;

// The pass's one line for the batch. `held` the PRs it holds on it ("#12 (ABC-1)"), `repair` what became
// of the repair: { key, state } of its ticket, { key, first: why } where a rerun comes first (baseRerun),
// { off: why no worker starts }, or { key, line } where the line says it whole (a repair merged with the
// base still red, repairAfter).
export function batchLine(r, { held = [], repair }) {
  const fix = repair?.off
    ? `The repair is a change on ${r.branch} that no ticket in the batch owns, so it is not one of your own steps: ${repair.off}`
    : repair?.line ? repair.line
    : repair?.first
      ? `No repair ticket is admitted yet: ${repair.first}. Repair ticket ${repair.key} is admitted if it fails again`
      : `Repair ticket ${repair.key} is ${repair.state}: its PR is the one merge the driver lets into ${r.branch} until the check passes`;
  const idle = untestedChecks(r).length ? ` ${untestedWords(r)}, so it stays red.` : '';
  return `${r.branch} is red: ${checkWords(r)} failed on its latest run there, since ${r.since}.${idle} The merge driver merges nothing into it until that passes. ` +
    `The last merges desk made: ${mergeWords(r)}.${held.length ? ` It holds ${held.join(', ')}.` : ''} ${fix}`;
}

// The repair ticket's file ($DESK_STATE/tickets/<key>.md), which its worker reads as its ticket. `after`,
// where given, is the repair of this red spell that merged before it ({ key, pr, merged_at }).
export function repairTicket(r, after = null) {
  return [
    `# ${r.repair_key}`, '',
    `Source: the autopilot pass, which read ${r.branch} red on a §4 Required check after desk's merges`, '',
    `The latest run on ${r.branch} of each check below failed, so the merge driver merges no other PR into ${r.branch} until it passes there.`, '',
    ...r.checks.map((c) => `- ${c.name}: failed at ${short(c.sha)}${c.url ? `, run ${c.url}` : ''}${c.jobs?.length ? `, failed jobs in its run: ${c.jobs.join(', ')}` : ''}`), '',
    ...(after ? [`An earlier repair of this red, ${after.key}${after.pr != null ? ` (PR #${after.pr})` : ''}, merged at ${after.merged_at}, and ${r.branch} failed again on a run that includes it: fix what still fails, not what it fixed.`, ''] : []),
    `The last merges desk made into ${r.branch}, newest first, the likeliest cause:`, '',
    ...(r.merges?.length ? r.merges.map((m) => `- PR #${m.pr}${m.ticket ? ` (${m.ticket})` : ''}${m.sha ? ` at ${short(m.sha)}` : ''}${m.at ? `, merged ${m.at}` : ''}`) : ['- none in the merge log']), '',
    'Read the failing run\'s log (gh run view), find the change that broke it, and fix it on a branch of your own with a PR into ' +
      `${r.branch}. Never revert a merge unless the fix is the revert, and never push to ${r.branch} itself.`, '',
    'Acceptance criteria:',
    ...r.checks.map((c) => `- ${c.name} passes on your PR's head, and on ${r.branch} once it merges.`),
    `- The batch's tests pass on your branch.`, '',
  ].join('\n');
}

// The triage record the repair ticket is admitted from (queue.mjs admit): a small fix with nothing to ask.
export const repairTriage = (r) => ({
  ticket: r.repair_key, type: 'Bug', status: 'To Do', summary: `${r.branch} is red on ${r.checks.map((c) => c.name).join(', ')}`,
  lane: 'A', lane_reason: `a red ${r.branch} the merge driver holds on; the failing run and the last merges are in the ticket file`,
  size: 'S', branch: `fix/${r.repair_key}`, files_in_scope: [], unknowns: [], already_met: [], links: 'n/a',
});

// A step that sets the runner up rather than building or testing the code: a dependency, browser or
// tool install, a cache restore, a checkout, GitHub's own `Set up job`, or an action named for one of them
// (`Run actions/checkout@v4`, `Run actions/setup-node@v4`, `Run actions/cache@v4`).
export const SETUP_STEP = /\b(?:install(?:s|ing)?|set ?up|setup-[\w-]+|checkout|restore|cache|npm ci)\b/i;
// The steps a run failed at that set its runner up, from `gh run view <id> --json jobs`: any of its
// jobs, so an install that failed one job explains the check downstream of it that found nothing to test.
export const setupFailed = (view) => (Array.isArray(view?.jobs) ? view.jobs : [])
  .flatMap((j) => (Array.isArray(j?.steps) ? j.steps : []).filter((x) => stepFailed(x) && SETUP_STEP.test(String(x?.name ?? ''))).map((x) => x.name));
// Whether each of `gates` started once every other job of the run had ended (skipped ones aside), as a
// summary gate does.
const startedLast = (jobs, gates) => {
  const ended = Math.max(...jobs.filter((j) => !gates.includes(j) && String(j?.conclusion ?? '').toLowerCase() !== 'skipped').map((j) => Date.parse(j?.completedAt)));
  return Number.isFinite(ended) && gates.every((j) => Date.parse(j?.startedAt) >= ended);
};
// The setup steps that alone turned the red check `check` red, so no test of its run failed: its own
// job's first failed step; or, where its job is a summary gate (startedLast), the first failed step of
// every other failed job. [] where any of those is not a setup step.
export function setupOnly(view, check) {
  const all = Array.isArray(view?.jobs) ? view.jobs : [];
  const failed = all.filter((j) => FAILED.has(String(j?.conclusion ?? '').toLowerCase()));
  const own = failed.find((j) => j.name === check);
  const step = (j) => { const x = (Array.isArray(j?.steps) ? j.steps : []).find(stepFailed)?.name; return SETUP_STEP.test(x ?? '') ? x : null; };
  if (!own) return [];
  if (step(own)) return [step(own)];
  const steps = failed.filter((j) => j !== own).map(step);
  return steps.every(Boolean) && startedLast(all, [own]) ? [...new Set(steps)] : [];
}
// The jobs of a run that ended by timeout rather than by a failing assertion: a job or step whose
// conclusion is timed_out, or a failed job whose annotations say a step or the job ran out of time
// (`The action '…' has timed out after 12 minutes`, `… has exceeded the maximum execution time of …`).
// notes(jobId): the job's annotations ([{ message }]), null or undefined unread.
const TIMEOUT_LINE = /\bhas timed out after \d+ minutes?\b|\bexceeded the maximum execution time\b/i;
const ENDED = new Set(['failure', 'timed_out', 'cancelled']);
// A job re-run for a timeout that times out on the base again this soon is too slow for its limit, not
// unlucky: the repair is admitted, or the red noted on the open one, rather than a second rerun.
export const TIMEOUT_AGAIN_MS = 24 * 3600e3;
export function timedOut(view, notes = () => null) {
  return (Array.isArray(view?.jobs) ? view.jobs : []).filter((j) => {
    const c = String(j?.conclusion ?? '').toLowerCase();
    if (c === 'timed_out' || (Array.isArray(j?.steps) && j.steps.some((x) => String(x?.conclusion ?? '').toLowerCase() === 'timed_out'))) return true;
    if (!ENDED.has(c)) return false;
    const lines = notes(j?.databaseId);
    return Array.isArray(lines) && lines.some((x) => TIMEOUT_LINE.test(String(x?.message ?? '')));
  }).map((j) => j.name);
}
// The failed jobs of a run its runner lost or killed (gate.mjs runnerFault), as [{ job, why }], where every
// other failed job is accounted for: one of `explained` (its timeouts), or a red check's own job (`gates`)
// that started once every other job of the run had ended (skipped ones aside), as a summary gate failing
// only because the jobs it needs did. [] otherwise. notes(jobId): the job's annotations as GitHub gives them.
export function runnerLost(view, notes = () => null, gates = [], explained = []) {
  const jobs = Array.isArray(view?.jobs) ? view.jobs : [];
  const lost = [], rest = [];
  for (const j of jobs.filter((x) => String(x?.conclusion ?? '').toLowerCase() === 'failure')) {
    const why = j?.databaseId ? runnerFault(notes(j.databaseId), j) : null;
    if (why) lost.push({ job: j.name, why });
    else if (!explained.includes(j?.name)) rest.push(j);
  }
  if (!lost.length || !rest.every((j) => gates.includes(j?.name))) return [];
  return startedLast(jobs, rest) ? lost : [];
}
// The runs a red base's checks failed in, re-run once before its repair is admitted where the runner
// failed them and not the code, as a PR's red check classed runner or resource is (fix-tries.mjs): a
// setup step failed in it, a job of it timed out, its runner was lost or killed (runnerLost), or every
// red check is a §4 Known flaky check (flaky: their names).
// reran: the run ids already re-run for a red base (a rerun keeps its run's id, and a rerun still going
// can read the base green and start a new spell, so the ids and not the spell say a rerun was had).
// view(id): the run's jobs, null unread; notes(jobId): a job's annotations; status(id): { status,
// conclusion }, null unread; perm: §3 ci-rerun.
// -> { rerun: [id], why } (re-run these, admit nothing), { wait: why } (a run or its rerun is still going, or
//    the rerun passed and the driver has yet to read it), or { admit: true, why? } (admit the repair as before).
// `timeouts` is the jobs re-run for a timeout before ({ job, at }); a rerun returns the ones it adds.
export function baseRerun(r, { reran = [], view, status, perm, notes = () => null, flaky = [], timeouts = [], now = Date.now() }) {
  // A check's run is named by its details URL (`…/actions/runs/<id>/job/<job>`).
  const ids = (r?.checks ?? []).map((c) => runIdFrom(c.url));
  if (!ids.length || ids.some((x) => !x)) return { admit: true };
  const runs = [...new Set(ids)];
  const plural = (xs) => (xs.length === 1 ? '' : 's');
  // The runs already re-run are read for how their rerun went; only the others can be re-run now.
  const had = runs.filter((x) => reran.includes(x)), fresh = runs.filter((x) => !reran.includes(x));
  if (had.length) {
    const st = had.map((x) => ({ id: x, s: status(x) }));
    // A rerun whose run cannot be read is not waited on, or a run gone for good would hold the repair for ever.
    const unread = st.filter((x) => !x.s).map((x) => x.id);
    if (unread.length) return { admit: true, why: `re-run once already, and run${plural(unread)} ${unread.join(', ')} could not be read since` };
    const going = st.filter((x) => String(x.s.status ?? '').toLowerCase() !== 'completed').map((x) => x.id);
    if (going.length) return { wait: `its failed run${plural(going)} ${going.join(', ')} ${going.length === 1 ? 'was' : 'were'} re-run once and ${going.length === 1 ? 'is' : 'are'} still going, so no repair is admitted until ${going.length === 1 ? 'it ends' : 'they end'}` };
    const again = st.filter((x) => String(x.s.conclusion ?? '').toLowerCase() !== 'success').map((x) => x.id);
    if (again.length) return { admit: true, why: `re-run once already, run${plural(again)} ${again.join(', ')} failed again` };
    if (!fresh.length) return { wait: `its re-run of run${plural(had)} ${had.join(', ')} passed, so no repair is admitted while the merge driver reads ${r.branch} again` };
  }
  // Why each run reads as the runner's, not the code's: a setup step, a timeout, a lost runner, or only known flaky checks.
  const allFlaky = (r.checks ?? []).length > 0 && r.checks.every((c) => flaky.includes(c.name));
  const outs = [];
  const read = new Map();
  const note = (id) => { if (!read.has(id)) read.set(id, notes(id)); return read.get(id); };
  const gates = (r.checks ?? []).map((c) => c.name);
  const unended = [];
  const why = fresh.map((x) => {
    // Read even for a flaky check, so a timeout on one is kept, and a second inside the window caught.
    const v = view(x);
    if ((Array.isArray(v?.jobs) ? v.jobs : []).some((j) => j?.status && String(j.status).toLowerCase() !== 'completed')) unended.push(x);
    const out = timedOut(v, note);
    outs.push(...out);
    if (allFlaky) return 'a §4 Known flaky check';
    const setup = setupFailed(v);
    const lost = runnerLost(v, note, gates, out);
    return [...(setup.length ? [`a setup step (${[...new Set(setup)].map((n) => `"${n}"`).join(', ')})`] : []), ...(out.length ? [`a timeout (${[...new Set(out)].map((n) => `"${n}"`).join(', ')})`] : []),
      ...(lost.length ? [`a runner fault (${lost.map((l) => `"${l.job}": ${l.why}`).join(', ')})`] : [])].join(' and ');
  });
  if (!why.every(Boolean)) return { admit: true };
  const recent = new Set(timeouts.filter((t) => t?.job && now - Date.parse(t.at) < TIMEOUT_AGAIN_MS).map((t) => t.job));
  const again = [...new Set(outs)].filter((j) => recent.has(j));
  if (again.length) return { admit: true, why: `${again.map((n) => `"${n}"`).join(', ')} timed out on ${r.branch} again within ${TIMEOUT_AGAIN_MS / 3600e3} hours of a rerun for a timeout, so it is not re-run again` };
  const named = [...new Set(why)].join('; ');
  if (perm !== 'yes') return { admit: true, why: `it failed at ${named}, but config §3 ci-rerun is "${perm ?? 'no'}", so it is not re-run first` };
  // GitHub refuses to re-run a run still going, and a refusal counts as the one try.
  if (unended.length) return { wait: `its failed run${plural(unended)} ${unended.join(', ')} failed at ${named}, the runner's and not the code's, and ${unended.length === 1 ? 'is' : 'are'} still going, so ${unended.length === 1 ? 'it is' : 'they are'} re-run once ${unended.length === 1 ? 'it ends' : 'they end'}` };
  const at = new Date(now).toISOString();
  return { rerun: fresh, timeouts: [...new Set(outs)].map((job) => ({ job, at })), why: `its failed run${plural(fresh)} ${fresh.join(', ')} failed at ${named}, the runner's and not the code's, so ${fresh.length === 1 ? 'it is' : 'they are'} re-run once before any repair is admitted` };
}

// The checks `branch` is read by: on a feature base (any branch but `home`, §0 Default branch), §4 Base
// checks where that row names any, as tests.yml's push runs on the default branch alone and a promotion
// PR's runs are not the base's (ghRead); else §4 Required checks.
export function checksFor(branch, { home, required = [], base = [] }) {
  const feature = home != null && branch !== home && base.length > 0;
  return { checks: feature ? base : required, feature };
}
// The checks `branch` is read by from this repo's config (checksFor over §0 Default branch, §4 Required
// checks and §4 Base checks, `none` dropped): the driver's `check` and the pass's readBaseNow both read it.
export function configChecks(branch) {
  const names = (id) => [].concat(E.configValues(id) ?? []).filter((c) => c && !E.isNone(c));
  return checksFor(branch, { home: E.configValue('default-branch'), required: names('required-checks'), base: names('base-checks') });
}
// When the driver first read `sha` as `branch`'s tip: `was` (the kept { branch, sha, at }) while the tip
// is the same, else now.
export const tipSeen = (was, branch, sha, at) => (was?.branch === branch && was.sha === sha && typeof was.at === 'string' ? was : { branch, sha, at });
// How long a feature base's tip may have no run of a check it is read by before it has no CI.
export const NO_CI_MS = 30 * 60 * 1000;
export const TIP_FILE = 'base-tip.json';
// tipSeen read from and kept in <state>/base-tip.json, for the driver's noCi and the pass's headWait; `dry` writes nothing.
export function keepTip(state, branch, sha, { dry = false } = {}) {
  let was = null;
  try { was = JSON.parse(readFileSync(join(state, TIP_FILE), 'utf8')); } catch { /* none kept yet */ }
  const seen = tipSeen(was, branch, sha, new Date().toISOString());
  if (seen !== was && !dry) { mkdirSync(state, { recursive: true }); writeFileSync(join(state, TIP_FILE), `${JSON.stringify(seen)}\n`); }
  return seen;
}
export const NO_CI_FILE = 'base-no-ci.json';
// A feature base whose tip has no run, of any status, of any of `checks` NO_CI_MS after it was first read
// (`seen`, tipSeen) has no CI on its head: what would read unknown, or green from below the tip, reads
// { state: 'no_ci', sha, since, checks } instead, which the driver merges on as on unknown. Red stays red.
// `waiting` is the tip's push workflow runs ([{ id, status }], ghRead.waiting; null unread): one not yet
// completed is a run whose jobs have not started, as base-tests.yml's run waiting on its concurrency
// group behind a running one is, and it posts no check run until it starts, so the tip has CI coming.
export const waitingRun = (runs) => Array.isArray(runs) && runs.some((r) => typeof r?.status === 'string' && r.status.toLowerCase() !== 'completed');
// A completed run from the workflow job a check reports under (`<job>` or `<job> / …` for a check named
// `<job> / <called>`) is CI having run there too, skipped included: base-tests.yml's gate runs on every
// push and skips the `base tests` job where it reads the branch as a ticket's.
const callerOf = (name) => (name.includes(' / ') ? name.slice(0, name.indexOf(' / ')) : null);
export function noCi(s, { checks, tipRuns, seen, waiting = null, now = Date.now() }) {
  if (!(s.state === 'unknown' || (s.state === 'green' && s.tip_pending)) || !Array.isArray(tipRuns) || !seen) return s;
  if (tipRuns.some((r) => checks.includes(r?.name))) return s;
  const callers = checks.map(callerOf).filter(Boolean);
  const ranUnder = (r) => String(r?.status ?? '').toLowerCase() === 'completed' && typeof r?.name === 'string'
    && callers.some((c) => r.name === c || r.name.startsWith(`${c} / `));
  if (tipRuns.some(ranUnder)) return s;
  if (waitingRun(typeof waiting === 'function' ? waiting() : waiting)) return s;
  const at = Date.parse(seen.at);
  if (!Number.isFinite(at) || now - at < NO_CI_MS) return s;
  return { state: 'no_ci', sha: seen.sha, since: seen.at, checks,
    why: `no run of ${checks.map((c) => `"${c}"`).join(', ')} on the tip ${short(seen.sha)} since it was first read at ${seen.at}` };
}
// The no-CI record while it is current (live); else null.
// The driver's record of offline self-hosted runners (gate.mjs offlineRecord) while it is current; else null.
export function liveOffline(state, o) {
  let r;
  try { r = JSON.parse(readFileSync(join(state, OFFLINE_FILE), 'utf8')); } catch { return null; }
  return r && Array.isArray(r.runners) ? live(r, o) : null;
}
export function liveNoCi(state, o) {
  let r;
  try { r = JSON.parse(readFileSync(join(state, NO_CI_FILE), 'utf8')); } catch { return null; }
  return r && typeof r.branch === 'string' ? live(r, o) : null;
}

// The record to keep for state `s` read now, carrying `since` from the one before while it is red.
export function nextRecord(was, s, { branch, merges, at }) {
  if (s.state !== 'red') return null;
  const since = was?.branch === branch ? was.since ?? at : at;
  return { branch, sha: s.sha, checks: s.checks, merges, repair_key: E.baseRedKey(branch, since), since, at, ...(s.no_work?.length ? { no_work: s.no_work } : {}) };
}
// A red spell keeps its `since`, so its repair key, however its cause changes. A repair that merged with
// the base still red is followed by one more, keyed from its merge time (baseRedKey(branch, merged_at)),
// once a failed run on a commit that holds its merge shows the red outlived it; each repair merged keys
// the next. Past REPAIR_CAP repairs of the base merged within REPAIR_CAP_MS, any spell's, no further one
// starts, the first of a new spell included. The cap is per failure (redSignature): a repair counts only
// where the red it was admitted for failed the same way as the red now, so a new failure on the same
// check starts a repair whatever came before. A check whose log or jobs were not read (no `files` or no
// `jobs` list: a read that found none keeps an empty one, and a check with no Actions run is never read)
// has `?` for what was not read, which matches anything on that check only: the repairs of that check
// count, never one of another check. A repair row with no `red_sig` was admitted before rows kept one:
// its failure is unknown, so it does not count.
export const REPAIR_CAP = 2;
export const REPAIR_CAP_MS = 24 * 3600e3;
// The repair the spell of red record `r` is on. row(key): its queue row, null for none (or one closed
// unmerged, which is done with); contains(row): { holds: true | false | null (unread), merge?, why? },
// whether a red check's failed run is on a commit holding that merged row's merge; merged: every repair
// of this base merged, any spell's ([{ key, merged_at }]).
// -> { key, after }  the repair to work on or admit (`after` the merged repair it follows: { key, row }, or null)
//    { wait, last, merge?, why? }  no repair yet: the red run is from before `last` merged ('before'), or unread
//    { cap, last, key }  no repair: `cap` the repairs of this same failure merged within the window, `key` the one the line names
// A red's failure signature: per red check, `<name>|<jobs>|<files>`, the failed jobs of its run and the
// test files its log failed on (failingFiles), each sorted and comma-joined, so two reads of the same
// failure give the same one; UNREAD (`?`) for a list that was not read. The repair admitted for a red keeps
// it on its row (`red_sig`).
export const UNREAD = '?';
const listOf = (v) => (Array.isArray(v) ? [...v].sort().join(',') : UNREAD);
export const redSignature = (r) => (r?.checks ?? []).filter(Boolean).map((c) => [c.name, listOf(c.jobs), listOf(c.files)].join('|')).sort();
// The `queue.mjs set` pair that stores red `r`'s signature on its repair's row.
export const redSigField = (r) => `red_sig=${JSON.stringify(redSignature(r))}`;
// The failed runs red `r` names, each by its Actions run id where its URL names one (a rerun of its
// failed jobs keeps the id), else by the URL. The repair admitted for a red keeps them on its row (`red_runs`).
const runKey = (url) => (url ? runIdFrom(url) ?? String(url) : null);
export const redRuns = (r) => [...new Set((r?.checks ?? []).map((c) => runKey(c?.url)).filter(Boolean))];
export const redRunsField = (r) => `red_runs=${JSON.stringify(redRuns(r))}`;
// Both pairs the pass sets on a repair it admits for red `r`: its failure, for the cap, and its failed runs,
// so a later red on the same run is held by it while it is parked (pass/base-repair-stalled.mjs).
export const repairFields = (r) => [redSigField(r), redRunsField(r)];
// The failed runs a repair's ticket file names: repairTicket's `run <url>` lines, and the `(run <url>)` of
// each later red the pass appended to it. A row admitted before rows kept `red_runs` names its run only there.
export const ticketRuns = (text) => [...new Set([...String(text ?? '').matchAll(/\brun (https?:\/\/[^\s,)]+)/g)].map((m) => runKey(m[1])))];
// Repair `key`'s ticket file under state directory `state` ($DESK_STATE/tickets/<key>.md), null unread.
export const repairTicketText = (state, key) => { try { return readFileSync(join(state, 'tickets', `${key}.md`), 'utf8'); } catch { return null; } };
// The failed runs repair row `t` names: those it was admitted for (`red_runs`), those it was told of since
// (`red_again`, the pass's note of a later red), and those its ticket file's text `text` names (ticketRuns).
export const repairRuns = (t, text = null) => [...new Set([...(Array.isArray(t?.red_runs) ? t.red_runs.map(String) : []), ...redRuns(t?.red_again), ...ticketRuns(text)])];
// Whether repair row `t` is of a failed run red `r` names. A row that names no run is of none.
export function sameRun(t, r, text = null) {
  const had = repairRuns(t, text);
  return redRuns(r).some((k) => had.includes(k));
}
// Whether merged repair `m` was of the failure red `r` fails on: the same checks, each with the same jobs
// and files, where a part either side did not read (UNREAD) matches any.
const parts = (e) => { const [name, ...rest] = String(e).split('|'); return { name, rest }; };
export function sameFailure(m, r) {
  if (!Array.isArray(m?.red_sig)) return false;
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const was = m.red_sig.map(parts).sort(byName), now = redSignature(r).map(parts).sort(byName);
  if (was.length !== now.length) return false;
  return now.every((n, i) => n.name === was[i].name && n.rest.length === was[i].rest.length
    && n.rest.every((v, j) => v === UNREAD || was[i].rest[j] === UNREAD || v === was[i].rest[j]));
}
export function repairAfter(r, { row, contains, merged = [], now = Date.now() }) {
  let key = r.repair_key, last = null;
  const seen = new Set();
  for (let w = row(key); w?.merged_at && !seen.has(key); w = row(key)) {
    seen.add(key);
    last = { key, row: w };
    key = E.baseRedKey(r.branch, w.merged_at);
  }
  if (row(key)) return { key, after: last };
  if (last) {
    const c = contains(last.row) ?? {};
    if (c.holds !== true) return { wait: c.holds === false ? 'before' : 'unread', last, merge: c.merge ?? null, why: c.why ?? null };
  }
  const cap = merged.filter((m) => now - Date.parse(m.merged_at) < REPAIR_CAP_MS && sameFailure(m, r));
  if (cap.length >= REPAIR_CAP) return { cap, last, key: last?.key ?? key };
  return { key, after: last };
}

// The checks a red record holds red only because its newest passes tested nothing (baseState no_work).
export const untestedChecks = (r) => [...new Set((r?.no_work ?? []).map((w) => w?.name).filter(Boolean))];
export const untestedWords = (r) => `${r.branch}'s last green run tested nothing for ${untestedChecks(r).map((n) => `"${n}"`).join(', ')}`;

// `read` for baseState with what does not change kept in `cache` (read-cache.mjs openCache), so a driver
// whose base has not moved reads no commit and no check runs on its next loop: each commit's parent,
// and each commit's check runs once there is at least one and every one has completed. A commit with a
// run still queued or going is read again every loop until they have all completed, and so is the tip
// while any of `required` has no run on it yet: a run GitHub creates late (a workflow_run workflow, an
// app that posts its check afterwards) is pending as far as the base is concerned, and a kept list
// without it would read the tip's parent in its place. The tip is always read; a tip read that gives no
// parent (git ls-remote) takes it from commit(), kept too.
// A list holding a failure is kept only RED_KEEP_MS, not the cache's whole lifetime: a rerun of a red
// run on the same commit (by hand, or the pass's) changes it (the check-runs read, filter=latest, gives
// the rerun's newest attempt), and the driver holds every merge until it reads that, while a green list
// stays as it is. A list holding a cancelled run is kept the same way: the walk passes over that run, and
// a rerun of it on the same commit can fail.
export const RED_KEEP_MS = 5 * 60 * 1000;
export function cachedRead(read, cache, required = [], { now = Date.now() } = {}) {
  let tipSha = null;
  const keep = (c) => { if (c && cache.get(`commit:${c.sha}`) === undefined) cache.set(`commit:${c.sha}`, c.parent ?? null); return c; };
  const commit = (sha) => {
    const parent = cache.get(`commit:${sha}`);
    return parent !== undefined ? { sha, parent } : keep(read.commit(sha));
  };
  return {
    tip: (branch) => {
      const t = read.tip(branch);
      if (!t) return null;
      tipSha = t.sha;
      return t.parent === undefined ? commit(t.sha) : keep(t);
    },
    commit,
    work: read.work,
    files: read.files,
    lines: read.lines,
    jobs: read.jobs,
    waiting: read.waiting,
    runs: (sha) => {
      const kept = cache.get(`runs:${sha}`);
      // A bare list is a green one; one holding a failure or a cancelled run was kept before such lists were dated, and is read again.
      if (Array.isArray(kept) && !redOrCancelled(kept)) return kept;
      if (kept?.red != null && now - kept.red <= RED_KEEP_MS && Array.isArray(kept.runs)) return kept.runs;
      const runs = read.runs(sha);
      if (allCompleted(runs) && (sha !== tipSha || required.every((name) => runs.some((r) => r?.name === name)))) cache.set(`runs:${sha}`, redOrCancelled(runs) ? { red: now, runs } : runs);
      return runs;
    },
  };
}

const json = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };
export { ETAG_MS, condGet };
// Keep old, possibly truncated cached lists out of this read.
export const RUNS_JQ = `${CHECK_RUNS_JQ} | {total_count, check_runs}`;
const SHA = /^[0-9a-f]{40}$/;
export const jobIdFrom = (url) => /\/job\/(\d+)/.exec(String(url ?? ''))?.[1] ?? null;
export { originIs, lsRemoteTip };
// The gh-side projections condGet sends, each a subset of the REST body in its own shape.
export const COMMIT_JQ = '{sha, parents: ((.parents // [])[:1] | map({sha}))}';
export const PUSH_RUNS_JQ = '{total_count, workflow_runs: (.workflow_runs | if type == "array" then map({id, status, conclusion}) else null end)}';
// The REST reads for baseState. With `cache` (the one cachedRead keeps), every read goes conditionally
// (condGet): the tip read by branch name and the check runs of a commit that not every required check
// has run on, which a check that never runs on a push leaves the tip in on every loop; and, once
// cachedRead's own entries expire, the walk below the tip, which then costs only 304s.
// A commit's check runs are only its push runs' (to `branch`, where given): the check-runs read names
// no event, so a pull_request run on a commit the base shares (a promotion PR's head) is dropped by its
// Actions run id. A check run naming no Actions run is kept, as no event can be read for it. A failed
// check run of a push run that was cancelled reads as cancelled: a summary job that runs always fails
// when the shards it needs were cancelled, though nothing failed.
export function ghRead(repo, { cache = null, run = ghRun, viaGit = originIs(repo), branch = null } = {}) {
  const commit = (ref) => condGet(`repos/${repo}/commits/${encodeURIComponent(ref)}`,
    (c) => (SHA.test(c?.sha ?? '') ? { sha: c.sha, parent: c.parents?.[0]?.sha ?? null } : null),
    cache, run, COMMIT_JQ);
  // A GitHub Actions job's log, by the job id in its check run's URL (`…/actions/runs/<run>/job/<job>`); null unread.
  // One GitHub failed is kept failed in `cache` (unlessFailed), so it is not asked for again.
  // The last log read is kept, so a failing check's test files and FAIL lines (files, lines) are one download.
  let lastLog = null;
  const jobLog = (url) => {
    const id = jobIdFrom(url);
    if (!id) return null;
    if (lastLog?.id === id) return lastLog.log;
    const log = unlessFailed(cache, `job-log:${id}`, () => {
      const r = run(['api', `repos/${repo}/actions/jobs/${id}/logs`]);
      if (r?.error) return undefined;
      return r?.status !== 0 ? (unreadFailure(r?.status, r?.stderr) ? undefined : null) : String(r.stdout ?? '');
    });
    lastLog = { id, log };
    return log;
  };
  // The push workflow runs on `sha` (to `branch`, where given) as [{ id, status, conclusion }]; null unread, as is more than a page.
  const pushRuns = (sha) => condGet(`repos/${repo}/actions/runs?head_sha=${sha}${branch ? `&branch=${encodeURIComponent(branch)}` : ''}&event=push&per_page=100`,
    (j) => (Array.isArray(j?.workflow_runs) && !(Number(j.total_count) > j.workflow_runs.length) ? j.workflow_runs.map((r) => ({ id: String(r?.id), status: r?.status ?? null, conclusion: r?.conclusion ?? null })) : null),
    cache, run, PUSH_RUNS_JQ);
  return {
    // From origin where this checkout's origin is the repo, else (or when that read fails) the REST API.
    tip: (branch) => (viaGit ? lsRemoteTip(branch) : null) ?? commit(branch),
    commit,
    // Whether a passing job of a check the base was red on ran work (ranWork), kept in `cache` once read:
    // a finished job's log does not change.
    work: (w, prev) => {
      const id = jobIdFrom(w?.url), files = prev?.files ?? [];
      const key = id ? `work:${id}:${files.join(',')}` : null;
      const kept = key ? cache?.get(key) : undefined;
      if (kept) return kept;
      const log = jobLog(w?.url);
      const v = ranWork(log, files);
      if (log != null && key && cache) cache.set(key, v, { ttl: ETAG_MS });
      return v;
    },
    files: (url) => { const log = jobLog(url); return log == null ? null : failingFiles(log); },
    lines: (url) => { const log = jobLog(url); return log == null ? null : failingLines(log); },
    // The failed jobs of a check's run (`…/actions/runs/<run>/job/<job>`), its own job left out; null unread.
    jobs: (url) => {
      const id = runIdFrom(url);
      if (!id) return null;
      const r = run(['api', `repos/${repo}/actions/runs/${id}/jobs?per_page=100`, '--jq', '[.jobs[] | {id, name, conclusion}]']);
      const jobs = r?.error || r?.status !== 0 ? null : json(r.stdout);
      if (!Array.isArray(jobs)) return null;
      const own = jobIdFrom(url);
      return [...new Set(jobs.filter((j) => String(j?.id) !== own && FAILED.has(String(j?.conclusion ?? '').toLowerCase())).map((j) => j.name).filter(Boolean))];
    },
    runs: (sha) => {
      const path = `repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=100`;
      const checks = [];
      let total = Infinity;
      for (let page = 1; checks.length < total; page++) {
        const answer = condGet(page === 1 ? path : `${path}&page=${page}`,
          (j) => (Array.isArray(j?.check_runs) ? j : null), cache, run, RUNS_JQ);
        if (!answer || (page > 1 && answer.check_runs.length === 0)) return null;
        total = Number(answer.total_count) || answer.check_runs.length;
        checks.push(...answer.check_runs.map((r) => ({ name: r?.name, status: r?.status, conclusion: r?.conclusion, url: r?.details_url ?? r?.html_url ?? null, completed: r?.completed_at ?? null })));
      }
      if (!checks?.some((r) => runIdFrom(r.url))) return checks;
      // Read after the check runs, so every run a check run names already exists.
      const push = pushRuns(sha);
      if (!push) return null;
      const ids = new Set(push.map((p) => p.id));
      const cancelled = new Set(push.filter((p) => String(p.conclusion ?? '').toLowerCase() === 'cancelled').map((p) => p.id));
      return checks.filter((r) => { const id = runIdFrom(r.url); return !id || ids.has(id); })
        .map((r) => (cancelled.has(runIdFrom(r.url)) && FAILED.has(String(r.conclusion ?? '').toLowerCase()) ? { ...r, conclusion: 'cancelled' } : r));
    },
    // For noCi: read only where the tip has no run of a check.
    waiting: pushRuns,
  };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
const usage = () => {
  console.error('usage: base-red.mjs check --branch <name> [--repo <owner/name>] [--state <dir>] [--by <merger>] [--cache <file>] [--keys <k1,k2,…>]');
  process.exit(2);
};
function check(args) {
  const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1] ?? ''; };
  if (!flag('--branch')) usage();
  const branch = flag('--branch');
  const repo = flag('--repo') ?? E.ghRepo();
  const state = flag('--state') ?? E.stateDir();
  const { checks: required, feature } = configChecks(branch);
  // A cache shared across repos would answer one repo's SHA from another's, so its keys are repo-scoped
  // by living in the repo's own state directory, which the driver passes.
  const cache = openCache(flag('--cache') || null);
  // The tip's SHA is kept with a green read, so a repair closed on that read is not closed again on it.
  const base = cachedRead(ghRead(repo, { cache, branch }), cache, required);
  let tipSha = null, tipRuns = null;
  const read = { ...base,
    tip: (b) => { const t = base.tip(b); tipSha = t?.sha ?? null; return t; },
    runs: (sha) => { const r = base.runs(sha); if (sha === tipSha) tipRuns = r; return r; } };
  let s = required.length ? baseState({ required, branch, read, was: readBaseRed(state) }) : { state: 'none' };
  cache.save();
  if (feature && tipSha && s.state !== 'unread') {
    const seen = keepTip(state, branch, tipSha);
    s = noCi(s, { checks: required, tipRuns, seen, waiting: () => base.waiting?.(tipSha) ?? null });
  }
  s = keptRed(readBaseRed(state), s, { branch });
  const noCiPath = join(state, NO_CI_FILE);
  if (s.state === 'no_ci') { mkdirSync(state, { recursive: true }); writeFileSync(noCiPath, `${JSON.stringify({ branch, sha: s.sha, since: s.since, checks: s.checks, at: new Date().toISOString() })}\n`); }
  else if (s.state !== 'unread' && existsSync(noCiPath)) rmSync(noCiPath, { force: true });
  const path = baseRedPath(state);
  if (s.state === 'red') {
    const merges = lastMerges(readLog(), repo, flag('--by'), MERGES_SHOWN, readGreen(state, branch));
    const rec = nextRecord(readBaseRed(state), s, { branch, merges, at: new Date().toISOString() });
    mkdirSync(state, { recursive: true });
    writeFileSync(path, `${JSON.stringify(rec, null, 2)}\n`);
    const keys = String(flag('--keys') ?? '').split(',').map((k) => k.trim()).filter(Boolean);
    const follow = readFollow(state);
    const followed = follow?.repair_key === rec.repair_key && typeof follow.key === 'string' && keys.includes(follow.key) ? [follow.key] : [];
    const repairs = [...keys.filter((k) => E.isBaseRedKey(k, branch)), ...followed];
    const kept = s.kept === undefined ? '' : `; it reads unknown now (${s.kept ?? 'no completed run'}), so this red stands until a completed run reads green`;
    console.log(JSON.stringify({ ...s, repair_key: rec.repair_key, repairs: [...new Set([rec.repair_key, ...repairs])], line: `${holdLine(rec)}${kept}` }));
  } else {
    // Unknown with no current red record is no red: the driver merges as before, as on a green read.
    if (s.state !== 'unread' && existsSync(path)) rmSync(path, { force: true });
    // Only a green read of the tip itself moves the mark: one from below it would pass over the merges
    // whose checks are still going, which are the ones a red read next would blame.
    if (s.state === 'green' && !s.tip_pending) { mkdirSync(state, { recursive: true }); writeFileSync(join(state, GREEN_FILE), `${JSON.stringify({ branch, at: new Date().toISOString(), ...(tipSha ? { sha: tipSha } : {}) })}\n`); }
    console.log(JSON.stringify(s));
  }
}
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { check };
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(args);
}
