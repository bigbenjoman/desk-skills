#!/usr/bin/env node
// Keeps the Levers pages current: builds the view model, its Changes slices (view/changes-<n>.json) and
// renders the pages (levers-page.mjs renderPages: index.html, levers.html, lever-<name>.html,
// trends.html, changes.html, changes-<n>.html) under one machine-wide lock, and skips both while no
// input has changed and the last attempt is under REBUILD_MS old. A build that throws, or whose desk-q
// line reads broken, leaves the last good view.json and pages in place, records the error in build.json
// under `failed`, and marks every page with it.
//
//   node levers-refresh.mjs                         one refresh; prints its result as one JSON line, and exits 0
//   node levers-refresh.mjs --stopped timeout <ms> [<started>]  records a build the supervisor stopped at
//                                                   its <ms> limit, started at ISO time <started>
//   node levers-refresh.mjs --stopped error <why> [<started>]   records a build that died with no result
//
//   import { refresh, recordStopped, pageState, serveLevers, leversUrl, whereOf, inputOf } from './levers-refresh.mjs'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, mkdirSync, utimesSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deskConfigRoot } from './desk-env.mjs';
import { autopilotRoot, buildLock, buildRecord, buildView, inputFiles, leversDir, writeChangesSlices, writePages } from './levers-view.mjs';
import { ageWords, failureNote, isPageFile, pageView, renderPages, withFailure } from './levers-page.mjs';
import { writeSlices } from './levers-slices.mjs';
import { lock, unlock, writeJsonAtomic, writeTextAtomic } from './dir-lock.mjs';
import { inputsPrint } from './log-fingerprints.mjs';
import { isMapFile } from './unblock-page.mjs';
import { mapPagesDir } from './unblock-view.mjs';

// A page older than this is rebuilt whatever its inputs, so the ages it shows stay current.
const REBUILD_MS = 10 * 60 * 1000;
// A page older than this has missed the rebuild several supervisor ticks would have made, so desk-q
// warns that the supervisor may be stopped. Well past REBUILD_MS: a page waits up to one tick after
// turning REBUILD_MS old before a tick rebuilds it, and that wait is not a fault.
const STALE_MS = 30 * 60 * 1000;
// How long a refresh waits for another one's build before leaving the page to it.
const LOCK_WAIT_MS = 10_000;

const filesIn = (dir) => ({ dir, page: join(dir, 'index.html'), view: join(dir, 'view.json'), build: join(dir, 'build.json'), lock: buildLock(dir) });
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

// The inputs' names, sizes and modification times, hashed.
const fingerprint = (opts) => inputsPrint(inputFiles(opts));

// Where an input error is, as desk-q says it: "studia-web lever-evals.jsonl line 214". `repos` are the
// view's, each { slug, name, config }; a file under none of them is named alone.
export function whereOf(error, repos = [], root = autopilotRoot()) {
  const at = inputOf(error, repos, root);
  if (!at) return error?.message ?? 'an unknown error';
  return `${at.repo ? `${at.repo} ` : ''}${at.file}${at.line ? ` line ${at.line}` : ''}`;
}

// The input an error names: { repo (the name of the repo whose config or state holds it, or null), file
// (its base name), line }, or null for an error that names no file. Each caller words it.
export function inputOf(error, repos = [], root = autopilotRoot()) {
  if (!error?.file) return null;
  const r = repos.find((x) => x.config === error.file || error.file.startsWith(`${join(root, x.slug)}${sep}`));
  return { repo: r?.name ?? null, file: basename(error.file), line: error.line ?? null };
}

// What the last refresh left: the page, the view it was rendered from and build.json's failure.
// `builtAt` is the page's build time in ms, null with no page: the view's, or the page file's own
// time where that is older (a `levers-view build` rewrote view.json without rendering the page).
// `old` says opening it rebuilds it first (older than REBUILD_MS), and `stale` that no supervisor
// has rebuilt it (older than STALE_MS).
export function pageState({ dir = leversDir(), now = Date.now() } = {}) {
  const f = filesIn(dir);
  const view = readJson(f.view);
  const page = existsSync(f.page) ? f.page : null;
  const at = page && view ? Math.min(Date.parse(view.generated_at), statSync(f.page).mtimeMs) : NaN;
  const builtAt = Number.isNaN(at) ? null : at;
  const age = builtAt == null ? Infinity : now - builtAt;
  return { file: f.page, page, view, failed: readJson(f.build)?.failed ?? null, builtAt, old: age > REBUILD_MS, stale: age > STALE_MS };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
// The page files over loopback http, as VS Code opens a file:// link as source; a rebound host is refused.
// It listens on the port it last had where free, so a tab left open works again once desk-q is back. The
// unblock map's pages (unblock-refresh.mjs), in `maps`, are served under unblock/.
export function serveLevers(dir = leversDir(), maps = mapPagesDir()) {
  const portFile = join(dir, 'serve.port');
  const server = createServer((req, res) => {
    let host = '', name = '';
    try {
      host = new URL(`http://${req.headers.host}`).hostname;
      name = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1));
    } catch { /* refused below */ }
    let body = null;
    const map = name.startsWith('unblock/') ? name.slice('unblock/'.length) : null;
    const file = map == null ? isPageFile(name) && join(dir, name) : isMapFile(map) && join(maps, map);
    if (LOOPBACK.has(host) && file) try { body = readFileSync(file); } catch { /* a 404 */ }
    if (!body) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  });
  const listen = (port) => new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => { server.removeListener('error', fail); ok(); });
  });
  const was = Number(readJson(portFile)) || 0;
  return listen(was).catch((e) => (was ? listen(0) : Promise.reject(e))).then(() => {
    server.unref();
    const { port } = server.address();
    if (port !== was) try { writeTextAtomic(portFile, String(port)); } catch { /* the next run takes any port */ }
    return { server, origin: `http://127.0.0.1:${port}/` };
  });
}
// The Overview page's URL under a serveLevers origin.
export const leversUrl = (origin) => new URL('index.html', origin).href;

// Records a failed build under the lock already held: build.json keeps the last good build's record
// and adds `failed_at`, `last_good_at` (the kept page's build time, null with no page or one drawn
// from a broken view) and `failed` ({ at, reason, limit_ms?, error, where }, `reason` 'timeout' or
// 'error'), and the last good page, kept, gets a banner naming the failure. The page keeps its file time, which pageState
// reads as no later than its build. -> the `where` desk-q and the supervisor's log name it by.
function recordFailed(f, { attempted, fp, reason, limitMs = null, error, where }) {
  const prev = readJson(f.build);
  const { failed: _, failed_at: __, last_good_at: ___, ...kept } = prev ?? {};
  const at = new Date().toISOString();
  const failed = { at, reason, ...(limitMs ? { limit_ms: limitMs } : {}), error, where };
  let shown = null;
  try {
    if (existsSync(f.page)) {
      const drawn = pageView(readFileSync(f.page, 'utf8'));
      shown = drawn && drawn.line?.state !== 'broken' ? drawn.generated_at ?? null : null;
    }
  } catch { /* build.json still names it */ }
  const note = failureNote(failed, readJson(f.view)?.tz ?? 'UTC');
  for (const name of readdirSync(f.dir).filter(isPageFile)) {
    const file = join(f.dir, name);
    try {
      const html = readFileSync(file, 'utf8');
      const { mtime } = statSync(file);
      writeTextAtomic(file, withFailure(html, note));
      utimesSync(file, mtime, mtime);
    } catch { /* build.json still names it */ }
  }
  writeJsonAtomic(f.build, { ...kept, attempted_at: attempted, fingerprint: fp, failed_at: at, last_good_at: shown, failed });
  return where;
}

// A build whose desk-q line reads broken, which `levers-view build` was asked to keep out of `dir` (its
// command line, which Desk's Rebuild runs): recorded as a refresh records one, under the build lock the
// caller holds, with no fingerprint so the next refresh tries again. -> its `where`
export function recordBroken(dir, view, root = autopilotRoot()) {
  const error = view.line.error;
  return recordFailed(filesIn(dir), { attempted: new Date().toISOString(), fp: null, reason: 'error', error, where: whereOf(error, view.repos, root) });
}

// A build that never recorded its own end: the supervisor stopped it at its time limit (`reason`
// 'timeout', `limitMs` that limit), or it died with `message`; `startedAt` is when it was started. Takes
// the build lock, which a stopped build leaves behind with its dead pid, so the lock is cleared here.
// Another refresh may have taken that lock and built since, and then there is nothing to record.
// -> { ran: true, ok: false, where }, or { ran: false, why: 'superseded' }
export function recordStopped({ root = autopilotRoot(), configRoot = deskConfigRoot(), dir = leversDir(root), reason, limitMs = null, message = null, startedAt = null, waitMs = LOCK_WAIT_MS } = {}) {
  const f = filesIn(dir);
  mkdirSync(dir, { recursive: true });
  lock(f.lock, { waitMs });
  try {
    const started = Date.parse(startedAt);
    // A refresh records when it was attempted, a `levers-view build` only when it was built.
    const rec = readJson(f.build);
    if ([rec?.attempted_at, rec?.generated_at].some((t) => Date.parse(t) >= started)) return { ran: false, why: 'superseded' };
    const where = reason === 'timeout' ? `the build ran out of time after ${ageWords(limitMs / 1000).replace(/ ago$/, '')}` : message || 'the build stopped with no result';
    const attempted = new Date(Number.isNaN(started) ? Date.now() - (limitMs ?? 0) : started).toISOString();
    return { ran: true, ok: false, where: recordFailed(f, { attempted, fp: fingerprint({ root, configRoot }), reason, limitMs, error: { file: null, line: null, message: where }, where }) };
  } finally { unlock(f.lock); }
}

// One refresh. -> { ran: false, why: 'up_to_date' | 'busy' } or { ran: true, ok, line?, where? }.
// Never throws for a failed build: that is recorded, and the caller goes on.
export function refresh({ root = autopilotRoot(), configRoot = deskConfigRoot(), dir = leversDir(root), waitMs = LOCK_WAIT_MS } = {}) {
  const f = filesIn(dir);
  const due = (fp) => {
    const rec = readJson(f.build);
    return !rec || rec.fingerprint !== fp || !(Date.now() - Date.parse(rec.attempted_at) < REBUILD_MS) || (!rec.failed && !existsSync(f.page));
  };
  if (!due(fingerprint({ root, configRoot }))) return { ran: false, why: 'up_to_date' };
  mkdirSync(dir, { recursive: true });
  try { lock(f.lock, { waitMs }); } catch { return { ran: false, why: 'busy' }; }
  try {
    // Another refresh may have built while this one waited.
    const fp = fingerprint({ root, configRoot });
    if (!due(fp)) return { ran: false, why: 'up_to_date' };
    const t0 = Date.now();
    const attempted = new Date(t0).toISOString();
    let view = null;
    const fail = (error) => {
      const where = whereOf(error, view?.repos, root);
      return { ran: true, ok: false, where: recordFailed(f, { attempted, fp, reason: 'error', error, where }) };
    };
    try {
      view = buildView({ root, configRoot });
      if (view.line.state === 'broken') return fail(view.line.error);
      // The pages are rendered first and written last, so a render or write that fails before them
      // leaves the last good pages in place.
      const pages = renderPages(view);
      writeJsonAtomic(f.view, view);
      writeSlices(dir, view);
      writeChangesSlices(view, dir, Date.now());
      writePages(dir, pages);
      writeJsonAtomic(f.build, { ...buildRecord(view, Date.now() - t0), attempted_at: attempted, fingerprint: fp });
      return { ran: true, ok: true, line: view.line.state };
    } catch (e) { return fail({ file: null, line: null, message: e.message }); }
  } finally { unlock(f.lock); }
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const [flag, reason, arg, startedAt = null] = process.argv.slice(2);
  let r;
  try {
    r = flag === '--stopped'
      ? recordStopped(reason === 'timeout' ? { reason, limitMs: Number(arg) || null, startedAt } : { reason: 'error', message: arg ?? null, startedAt })
      : refresh();
  } catch (e) { r = { ran: true, ok: false, where: e.message }; }
  console.log(JSON.stringify(r));
}
