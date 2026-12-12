// The machine's one screenshot upload queue, shared by every repo's pass: <DESK_HOME>/upload-queue.json.
//
// A pass never runs upload-images.mjs itself. It adds the ticket's upload as a job, then pumps the
// queue: under one run lock, so no two passes drive the signed-in browser profile at once, it runs
// jobs one after the other, from whichever repo was served longest ago, each capped (--max) at what
// UPLOAD_PACE leaves of this minute's and this hour's uploads in the machine's upload log. A job whose
// upload stalls (the uploader's exit 7) sets one back-off that stops every repo's uploads until it
// ends, and its result carries the back-off's end (`until`), so its pass retries it no sooner. A job
// left part done by the cap (exit 8) keeps its place; any other end is a result, which the pass of
// the queue that added it takes and records on its ticket. A job belongs to its ticket's
// round (`round`, the ticket's upload_round when it was added): a spawn of the ticket's next round
// waits while an upload of it is running, or else drops it, in one step (claimForSpawn), a pump starts
// only a job still queued, and the pass records only results of the ticket's current round.
//
//   { jobs:    [{ queue, repo, root, key, round, pr, dir, approved, profile, at }]   queue: that batch's
//                                             queue.json; profile: its repo's signed-in browser profile
//     results: [{ ...job, code, out, until?, done_at }]   until: on a stall, when its back-off ends
//     served:  { [repo]: <when its last job started> }
//     backoff: { at, stalls, until, repo, pr } | null
//     running: { id, pr, pid, at } | null     the job an upload is running now (inFlight)
//     signin:  { [session file]: { at, why, mtime } }   GitHub refused that saved login (the
//                                             uploader's exit 6), until the file is written again (signedIn)
//     page:    { at, why, repo, pr, install } | null   the uploader found no comment composer on
//                                             GitHub's PR page, or no route a file reaches it by (its exit
//                                             7 saying "GitHub's PR page changed"), from the desk release
//                                             `install` (deskInstall)
//     selftest: { install, at, repo, pr, code, said } | null }   the self-test that release ran (selfTest)
//
// While `page` is set for the release a pass runs, the tickets whose jobs wait in the queue leave draft
// without their screenshots (uploadBroken): their PR bodies name the files queued, which their jobs put
// in once a release with a fix runs them.
// While a job's browser profile's saved GitHub login is not signed in (signedIn), no job uploading with
// it runs, from any repo: each keeps its place and spends no try, and one health item per login asks
// for the sign-in. Jobs with another login still run.
// While `page` is set, no pass running that release runs a job, from any repo: each keeps its place and
// spends no try, and needs-you lists one item for the machine. A pass on a release installed since runs
// them, and the first that gets past the composer clears it.
import { readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { alive, lock, tryLock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { browserProfile, deskHome, runBin } from './desk-env.mjs';
import { loginState } from './find-playwright.mjs';
import { UPLOAD_PACE } from './desk-design.mjs';
import { readUploadLog, uploadsBefore } from './upload-log.mjs';
import { EXIT_PACED, EXIT_THROTTLED, throttleMs, shotIndex, findShot } from './upload-batches.mjs';

export const uploadQueueFile = () => join(deskHome(), 'upload-queue.json');
export const EXIT_BUSY = 2;
export const EXIT_SIGNIN = 6;
const iso = (ms) => new Date(ms).toISOString();
export const jobId = (j) => `${j.queue}#${j.key}`;

export function readUploadQueue(file = uploadQueueFile()) {
  let q = null;
  try { q = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
  }
  return { jobs: Array.isArray(q?.jobs) ? q.jobs : [], results: Array.isArray(q?.results) ? q.results : [], served: q?.served ?? {}, backoff: q?.backoff ?? null, running: q?.running ?? null, signin: q?.signin && typeof q.signin === 'object' ? q.signin : {}, page: q?.page ?? null, selftest: q?.selftest ?? null };
}

// The PRs some jobs are for, once each, as "<repo> #<pr>".
export const waitingPrs = (jobs) => [...new Set(jobs.map((j) => `${j.repo} #${j.pr}`))];
// The queue paused on GitHub's PR page (`page`): { page, jobs, prs }, `prs` the PRs waiting in it, or
// null while uploads run. A queue that cannot be read pauses nothing. Every screen that names the pause
// reads it here and says how it ends with PAGE_RESUMES, so needs-you and desk-q never disagree.
export function uploadPause(file = uploadQueueFile()) {
  let q;
  try { q = readUploadQueue(file); } catch { return null; }
  return q.page ? { page: q.page, jobs: q.jobs, prs: waitingPrs(q.jobs) } : null;
}
export const PAGE_RESUMES = "It is desk's fault, not a step for you: once desk is installed again with a fix, the next upload that finds the composer resumes the queue";

// The uploader's exit 7 when it found no comment composer on the PR page, as against GitHub's rate limit.
const PAGE_CHANGED = /GitHub's PR page changed/;
// Which desk release this process runs, and so whose uploader its pass starts: runBin's real path (a
// release folder per install). Never the live bin, which an install mid-run moves to a release that
// has not tried the page.
function deskInstall() {
  try { return realpathSync(runBin()); } catch { return runBin(); }
}
const pageRecord = (out, end, job, install) => {
  const changed = PAGE_CHANGED.exec(out ?? '');
  return changed ? { at: iso(end), why: String(out).slice(changed.index).split('\n')[0], repo: job.repo, pr: job.pr, install } : null;
};

// Whether `queue`'s ticket `key` has a job waiting in the queue while the release this pass runs found
// GitHub's PR page changed: { why, at, pr, dir, files } (the page's record, the job's PR and screenshot
// directory, and the path of each file `names` names there, as the upload would find it), or null. A
// queue that cannot be read says null.
export function uploadBroken(queue, key, { names = [], file = uploadQueueFile(), install = deskInstall } = {}) {
  let q;
  try { q = readUploadQueue(file); } catch { return null; }
  if (!q.page || q.page.install !== install()) return null;
  const job = q.jobs.find((j) => j.queue === queue && j.key === key);
  if (!job) return null;
  let index = new Map();
  try { index = shotIndex(job.dir); } catch { /* gone: each file is named where the job looks */ }
  return { why: q.page.why, at: q.page.at, pr: job.pr, dir: job.dir, files: names.map((n) => findShot(index, n) ?? join(job.dir, n)) };
}

// Once for each desk release (install()), the uploader's self-test on the PR of the first job in the
// queue that can run here (eligible) with a signed-in login: run(job) is `upload-images.mjs --selftest`,
// -> { code, out }. Under the pump's run lock, so it never drives the profile beside an upload. A page
// change it finds pauses the queue as an upload's does; a route found clears the pause. It is not
// recorded where the profile was in use, so the next pass runs it. -> the line to report, or null where
// none ran (run already, no job, the lock held).
export function selfTest({ run, file = uploadQueueFile(), now = Date.now, install = deskInstall, eligible = () => true, login = (job) => signedIn({ profile: job.profile ?? undefined, file, now: now() }) }) {
  const at = install();
  const q = readUploadQueue(file);
  if (q.selftest?.install === at) return null;
  const job = q.jobs.find((j) => {
    if (!eligible(j)) return false;
    try { return login(j).ok; } catch { return false; }
  });
  if (!job) return null;
  const runLock = `${file}.run`;
  if (tryLock(runLock) !== true) return null;
  let r;
  try { r = run(job); } finally { unlock(runLock); }
  const end = now();
  const said = String(r.out ?? '').trim().split('\n').filter(Boolean).at(-1) ?? '';
  if (r.code === EXIT_BUSY) return `the uploader's self-test on ${job.repo} #${job.pr} found the shared browser profile in use; the next pass runs it`;
  withQueue(file, (w) => {
    w.selftest = { install: at, at: iso(end), repo: job.repo, pr: job.pr, code: r.code, said };
    const page = r.code === EXIT_THROTTLED ? pageRecord(r.out, end, job, at) : null;
    if (page) w.page = page;
    else if (r.code === 0) w.page = null;
  });
  return `the uploader's self-test for this install, on ${job.repo} #${job.pr} (exit ${r.code}): ${said.replace(/^\[upload\]\s*/, '')}`;
}
const pageWhy =(p) => `desk's screenshot uploader is broken: ${p.why} (an upload for ${p.repo} #${p.pr} at ${p.at}), so no repo's upload runs until desk is installed again with a fix`;

export const SIGNIN_CMD = 'node ~/.claude/desk/bin/github-signin.mjs';
const mtimeOf = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
// The uploader's exit 6 when GitHub turned the saved login away, as against playwright or config missing.
const REFUSED = /GitHub no longer accepts|saved GitHub login.* expired|no saved GitHub login/;
// Whether a browser profile's saved GitHub login can upload: { ok, file, why }, `file` its session
// file. Not while it is missing or past its expiry, nor while GitHub refused it (the queue's `signin`)
// and the session file has not been written since.
export function signedIn({ profile = browserProfile(), file = uploadQueueFile(), now = Date.now() } = {}) {
  const s = loginState(profile, now);
  if (s.status !== 'ok') return { ok: false, file: s.file, why: s.status === 'expired' ? `the GitHub login in ${s.file} expired at ${s.expiredAt}` : `no GitHub login in ${s.file}` };
  const r = readUploadQueue(file).signin[s.file];
  if (r && mtimeOf(s.file) <= r.mtime) return { ok: false, file: s.file, why: `GitHub turned away the saved login in ${s.file} at ${r.at}` };
  return { ok: true, file: s.file };
}
const signinWhy = (s) => `${s.why}, so no repo's screenshot upload with that login runs until it is signed in: ${SIGNIN_CMD}`;
// fn(queue) changes the queue under its file lock, and the queue is saved after if it changed (so a
// pass with nothing to upload writes nothing); returns fn's result.
export function withQueue(file, fn, { waitMs = 10_000 } = {}) {
  const dir = `${file}.lock`;
  lock(dir, { waitMs, timeout: (pid) => new Error(`the upload queue ${file} is locked by pid ${pid ?? '?'} past the ${waitMs / 1000}s wait`) });
  try {
    const q = readUploadQueue(file);
    const was = JSON.stringify(q);
    const out = fn(q);
    if (JSON.stringify(q) !== was) writeJsonAtomic(file, q);
    return out;
  } finally { unlock(dir); }
}

// Adds a ticket's upload, or moves its job to a new PR or directory; one job per ticket per queue.
export function enqueue(job, { file = uploadQueueFile(), now = Date.now } = {}) {
  return withQueue(file, (q) => {
    const at = q.jobs.findIndex((j) => jobId(j) === jobId(job));
    if (at < 0) q.jobs.push({ ...job, at: iso(now()) });
    else q.jobs[at] = { ...q.jobs[at], ...job, at: String(q.jobs[at].pr) === String(job.pr) ? q.jobs[at].at : iso(now()) };
    return q.jobs.length;
  });
}
export const isQueued = (q, queue, key) => q.jobs.some((j) => j.queue === queue && j.key === key);
// The job of `queue`'s ticket `key` an upload is running now, or null; a pump that has exited is not running it.
export const inFlight = (q, queue, key) => (q.running && q.running.id === jobId({ queue, key }) && alive(q.running.pid) ? q.running : null);
// As `queue`'s ticket `key` is about to spawn its next round, in one step under the queue's lock: the
// running upload of its last round's job, which the spawn waits for, or else null with that job
// dropped (the new round adds its own), so no pump can start it beside the new worker (a pump starts
// only a job still queued).
export function claimForSpawn(queue, key, { file = uploadQueueFile() } = {}) {
  return withQueue(file, (q) => {
    const up = inFlight(q, queue, key);
    if (up) return up;
    q.jobs = q.jobs.filter((j) => !(j.queue === queue && j.key === key));
    return null;
  });
}

// How many images may go now: what UPLOAD_PACE leaves of the minute and the hour before `at`.
export function pace(entries, at) {
  const { uploads_last_minute: minute, uploads_last_hour: hour } = uploadsBefore(entries, at);
  const allow = Math.max(0, Math.min(UPLOAD_PACE.perMinute - minute, UPLOAD_PACE.perHour - hour));
  return { allow, minute, hour,
    why: `this machine has uploaded ${minute} image(s) in the last minute and ${hour} in the last hour, against a pace of ${UPLOAD_PACE.perMinute} a minute and ${UPLOAD_PACE.perHour} an hour` };
}

// The job to run next: from the repo whose last job started longest ago (a repo never served first),
// then the oldest. `skip` holds the ids already run this pump.
export function pickJob(q, skip = new Set()) {
  const served = (j) => q.served?.[j.repo] ?? '';
  return q.jobs.filter((j) => !skip.has(jobId(j)))
    .sort((a, b) => (served(a) < served(b) ? -1 : served(a) > served(b) ? 1 : String(a.at) < String(b.at) ? -1 : String(a.at) > String(b.at) ? 1 : 0))[0] ?? null;
}

// The back-off after an exit 7. A stall (a batch that filled nothing) is one more in a row, doubling
// the wait as the uploader's own does; a run refused for its folder's earlier stall only waits it out.
// Either way the back-off ends no sooner than the time the uploader named.
export function backoffAfter(prev, out, end, job) {
  const named = Date.parse(/nothing is uploaded before (\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(out ?? '')?.[1] ?? '');
  const stalled = /throttled: batch \d+ filled no image/.test(out ?? '');
  const stalls = (prev?.stalls ?? 0) + (stalled ? 1 : 0);
  const until = Math.max(stalled || !Number.isFinite(named) ? end + throttleMs(Math.max(1, stalls)) : 0, Number.isFinite(named) ? named : 0);
  return { at: iso(end), stalls, until: iso(until), repo: job.repo, pr: job.pr };
}
export const backoffWhy = (b) => `an upload for ${b.repo} #${b.pr} stalled at ${b.at}, which is GitHub's rate limit, so no repo's upload runs before ${b.until}`;

// Runs the queue's jobs until it is empty, the pace is spent, an upload stalls or the profile is in
// use, each job at most once (`tried` holds the ids already run, across one pass's pumps), passing over
// each job whose login is not signed in. run(job, max) runs the uploader and returns { code, out };
// login(job) is signedIn for the job's profile; install() is deskInstall. A job eligible(job) refuses is
// passed over untouched, left queued for a pass that can run it, as if it were not in the queue.
// -> { ran: [{ job, code }], stop: why it stopped short (or left a job waiting on a sign-in), or null }.
export function pump({ run, file = uploadQueueFile(), now = Date.now, uploadLog = () => readUploadLog(), tried = new Set(), login = (job) => signedIn({ profile: job.profile ?? undefined, file, now: now() }), install = deskInstall, eligible = () => true }) {
  const runLock = `${file}.run`;
  const holder = tryLock(runLock);
  if (holder !== true) return { ran: [], stop: `another pass is uploading from the machine's upload queue (pid ${holder ?? '?'})` };
  const ran = [];
  let stop = null;
  let waits = null;
  const passed = new Set(tried);
  try {
    for (;;) {
      const t = now();
      const q = readUploadQueue(file);
      if (Date.parse(q.backoff?.until ?? '') > t) { stop = backoffWhy(q.backoff); break; }
      if (q.page && q.page.install === install()) { stop = pageWhy(q.page); break; }
      const job = pickJob(q, passed);
      if (!job) break;
      if (!eligible(job)) { passed.add(jobId(job)); continue; }
      let s;
      try { s = login(job); } catch (e) { s = { ok: false, why: `the browser profile's GitHub login could not be read (${e.message})` }; }
      if (!s.ok) { passed.add(jobId(job)); waits ??= signinWhy(s); continue; }
      if (q.signin[s.file]) withQueue(file, (w) => { delete w.signin[s.file]; });
      const p = pace(uploadLog(), new Date(t));
      if (p.allow <= 0) { stop = `the upload pace is spent: ${p.why}`; break; }
      tried.add(jobId(job)); passed.add(jobId(job));
      // Started only if it is still queued as picked: a spawn of its ticket's next round may have
      // dropped it (claimForSpawn) since the queue was read.
      const started = withQueue(file, (w) => {
        if (!w.jobs.some((j) => jobId(j) === jobId(job) && String(j.pr) === String(job.pr) && j.dir === job.dir)) return false;
        w.served[job.repo] = iso(t); w.running = { id: jobId(job), pr: job.pr, pid: process.pid, at: iso(t) };
        return true;
      });
      if (!started) continue;
      let r;
      try { r = run(job, p.allow); } finally { withQueue(file, (w) => { w.running = null; }); }
      ran.push({ job, code: r.code });
      const end = now();
      // GitHub turning the login away keeps the job queued, as the cap does, and passes over every
      // job with that login, from any repo, till its session file is written again.
      const refused = r.code === EXIT_SIGNIN && REFUSED.test(r.out ?? '');
      // No composer on GitHub's page keeps the job queued, as a refused login does, and pauses every
      // repo's jobs: each would find the same page.
      const changed = r.code === EXIT_THROTTLED ? pageRecord(r.out, end, job, install()) : null;
      stop = withQueue(file, (w) => {
        if (changed) {
          w.page = changed;
          return pageWhy(w.page);
        }
        if (r.code === EXIT_THROTTLED) w.backoff = backoffAfter(w.backoff, r.out, end, job);
        if ([0, 4, EXIT_PACED].includes(r.code)) { w.backoff = null; w.page = null; }
        if (r.code === EXIT_PACED) return null;
        if (refused) {
          w.signin[s.file] = { at: iso(end), why: String(r.out).trim().split('\n').at(-1) ?? '', mtime: mtimeOf(s.file) };
          waits ??= signinWhy({ why: `GitHub turned away the saved login in ${s.file} at ${iso(end)}` });
          return null;
        }
        const i = w.jobs.findIndex((j) => jobId(j) === jobId(job) && String(j.pr) === String(job.pr) && j.dir === job.dir);
        if (i >= 0) w.jobs.splice(i, 1);
        w.results.push({ ...job, code: r.code, out: r.out, ...(r.code === EXIT_THROTTLED ? { until: w.backoff.until } : {}), done_at: iso(end) });
        if (r.code === EXIT_THROTTLED) return backoffWhy(w.backoff);
        return r.code === EXIT_BUSY ? 'the shared browser profile is in use' : null;
      });
      if (stop) break;
    }
  } finally { unlock(runLock); }
  return { ran, stop: stop ?? waits };
}

// The upload steps that failed in a batch's last pass before any upload could end with a result: the
// queue did not run, a job did not join it, or its results were not read. Kept as
// <state>/upload-fault.json for needs-you, { since, at, faults: [{ key, pr, why }] } with `key` and
// `pr` null where the fault is no one ticket's, and removed by the first pass that has none.
const faultFile = (state) => join(state, 'upload-fault.json');
export function readUploadFault(state) {
  try {
    const r = JSON.parse(readFileSync(faultFile(state), 'utf8'));
    return Array.isArray(r?.faults) && r.faults.length ? r : null;
  } catch { return null; }
}
export function settleUploadFault(state, faults, { now = Date.now } = {}) {
  if (!faults.length) { rmSync(faultFile(state), { force: true }); return; }
  const at = iso(now());
  writeJsonAtomic(faultFile(state), { since: readUploadFault(state)?.since ?? at, at, faults });
}

// Takes the results of the jobs `queue` (a batch's queue.json) added, oldest first. A result no pass
// has taken in a week is a batch that has gone, and is dropped.
export const RESULT_KEEP_MS = 7 * 24 * 60 * 60_000;
export function takeResults(queue, { file = uploadQueueFile(), now = Date.now } = {}) {
  return withQueue(file, (q) => {
    const mine = q.results.filter((r) => r.queue === queue);
    q.results = q.results.filter((r) => r.queue !== queue && !(now() - Date.parse(r.done_at) > RESULT_KEEP_MS));
    return mine;
  });
}
