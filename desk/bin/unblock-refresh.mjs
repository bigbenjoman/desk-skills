#!/usr/bin/env node
// Keeps the unblock map's pages current: asks unblock-view.mjs for the view, which it builds again only once
// an input has changed or it is 10 minutes old, and renders a page per repo (unblock-page.mjs) from a new one.
// A build that fails, or a repo with a queue that cannot be read, leaves the last good map in place with a
// note naming the failure. Run by each supervisor tick, and by desk-q before it opens an old map.
//
//   node unblock-refresh.mjs                                     one refresh; prints its result as one JSON line, and exits 0
//   node unblock-refresh.mjs --force                             the same, building a new view though nothing changed
//   node unblock-refresh.mjs --stopped timeout|error <detail> [<started>]   records a build that was stopped or died,
//                                                                started at ISO time <started>
//
//   import { refresh, recordStopped, mapState, mapDrawn } from './unblock-refresh.mjs'
//
// Under ~/.desk-autopilot/unblock/: pages/<slug>.html; pages/<slug>.json, the view that page was drawn from;
// pages.json, the record desk-q's line reads: { v, at (the view's), attempted_at, failed, repos: { <slug>: { name,
// built_at, failed, line (unblock-page.mjs mapFigures), lost } } }, `failed` { at, why, detail } or null; and
// unexplained.jsonl, a line for each change in the tickets of a repo that no root holds.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { appPath } from './desk-app.mjs';
import * as E from './desk-env.mjs';
import { jiraBrowseOf } from './desk-q-json.mjs';
import { lock, unlock, writeJsonAtomic, writeTextAtomic } from './dir-lock.mjs';
import { STALE_MS, isMapFile, mapFigures, mapFile, renderMap } from './unblock-page.mjs';
import { REBUILD_MS, mapPagesDir, unblockDir, unblockView, unreadOf } from './unblock-view.mjs';

const VERSION = 1;
const LOCK_WAIT_MS = 10_000;
// A forced refresh waits out a build another process is making: past the supervisor's 60-second limit on one.
const FORCE_WAIT_MS = 70_000;

const filesIn = (dir) => ({ record: join(dir, 'pages.json'), pages: mapPagesDir(dir), lock: join(dir, 'pages.lock'), lost: join(dir, 'unexplained.jsonl') });
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const readRecord = (f) => { const r = readJson(f.record); return r?.v === VERSION ? r : null; };
const iso = (ms) => new Date(ms).toISOString();
const firstLine = (s) => String(s ?? '').split('\n')[0];

// ---- links -------------------------------------------------------------------------------------

const quiet = (fn) => { try { return fn(); } catch { return null; } };
// Where repo `slug`'s map links to, `inbox(key)` its link into the Inbox.
export function mapLinks(slug, inbox) {
  const browse = quiet(() => jiraBrowseOf(slug));
  return {
    pr: (repo, n) => { const gh = quiet(() => E.ghRepoOfSlug(repo)); return gh ? `https://github.com/${gh}/pull/${n}` : null; },
    ticket: (key) => (browse ? `${browse}${encodeURIComponent(key)}` : null),
    inbox,
  };
}
// The page's. The Inbox is Desk.app's, so there is a link to it only where that is installed.
function linksOf(slug) {
  const app = existsSync(appPath());
  return mapLinks(slug, (key) => (app ? `desk://inbox${key ? `/${slug}/${encodeURIComponent(key)}/parked` : ''}` : null));
}

// ---- writing -----------------------------------------------------------------------------------

const drawnIn = (f, slug) => readJson(join(f.pages, `${slug}.json`));
// Draws `slug`'s page from the view it was last drawn from, with `failed`'s note. Nothing with none kept.
function redraw(f, slug, others, failed) {
  const good = drawnIn(f, slug);
  if (good) writeTextAtomic(join(f.pages, mapFile(slug)), renderMap(good.repo, { at: good.at, name: good.name, links: linksOf(slug), others, failed }));
}
const othersOf = (repos, slug) => repos.filter((r) => r.slug !== slug).map((r) => ({ name: r.name, file: mapFile(r.slug) }));

// A failed build, under the lock already held: every page keeps its map and gains the note.
function recordFailed(f, { attempted, why, detail }) {
  const rec = readRecord(f) ?? { v: VERSION, at: null, repos: {} };
  const failed = { at: iso(Date.now()), why, detail: firstLine(detail) || null };
  const repos = Object.entries(rec.repos).filter(([, r]) => r.built_at).map(([slug, r]) => ({ slug, name: r.name }));
  for (const { slug } of repos) try { redraw(f, slug, othersOf(repos, slug), failed); } catch { /* the record still names it */ }
  writeJsonAtomic(f.record, { ...rec, attempted_at: attempted, failed });
  return { ran: true, ok: false, where: `${why}${failed.detail ? `: ${failed.detail}` : ''}` };
}

// One refresh. -> { ran: false, why: 'up_to_date' | 'busy' }, or { ran: true, ok, pages, where?, lost? }: `where`
// names each failure, `lost` each repo whose tickets that no root holds have changed. Never throws for a failed build.
// With `force` the kept view never stands for a new one, so it is never up_to_date.
export function refresh({ now = Date.now(), dir = unblockDir(), force = false, waitMs = force ? FORCE_WAIT_MS : LOCK_WAIT_MS, build = () => unblockView({ now, dir, force, waitMs }) } = {}) {
  const f = filesIn(dir), attempted = iso(now);
  mkdirSync(f.pages, { recursive: true });
  try { lock(f.lock, { waitMs }); } catch { return { ran: false, why: 'busy' }; }
  try {
    const rec = readRecord(f);
    let view;
    try { view = build(); } catch (e) { return recordFailed(f, { attempted, why: 'desk hit an error', detail: e?.message ?? e }); }
    if (rec && !rec.failed && rec.at === view.at && Object.entries(rec.repos).every(([slug, r]) => !r.built_at || existsSync(join(f.pages, mapFile(slug))))) return { ran: false, why: 'up_to_date' };
    const names = new Map(E.configuredRepos().map((r) => [r.slug, r.ghRepo.split('/').at(-1)]));
    const repos = view.repos.map((r) => ({ slug: r.slug, name: names.get(r.slug) ?? r.slug }));
    const out = {}, where = [], lost = [];
    for (const r of view.repos) {
      const { slug } = r, { name } = repos.find((x) => x.slug === slug), others = othersOf(repos, slug), was = rec?.repos[slug] ?? null;
      const fail = (why, detail) => {
        const failed = { at: view.at, why, detail: firstLine(detail) || null };
        where.push(`${name}: ${why}${failed.detail ? `: ${failed.detail}` : ''}`);
        try { redraw(f, slug, others, failed); } catch { /* the record still names it */ }
        out[slug] = { name, built_at: was?.built_at ?? null, failed, line: was?.line ?? null, lost: was?.lost ?? [] };
      };
      const unread = unreadOf(view.unread, slug);
      if (unread.length) { fail('desk could not read the queue', unread.join('; ')); continue; }
      try {
        const html = renderMap(r, { at: view.at, name, links: linksOf(slug), others });
        writeJsonAtomic(join(f.pages, `${slug}.json`), { at: view.at, name, repo: r });
        writeTextAtomic(join(f.pages, mapFile(slug)), html);
        const keys = r.unexplained.map((u) => u.key).sort();
        if (JSON.stringify(keys) !== JSON.stringify(was?.lost ?? [])) {
          appendFileSync(f.lost, `${JSON.stringify({ at: view.at, repo: slug, unexplained: r.unexplained })}\n`);
          if (keys.length) lost.push(`${name}: ${keys.join(', ')}`);
        }
        out[slug] = { name, built_at: view.at, failed: null, line: mapFigures(r), lost: keys };
      } catch (e) { fail('desk hit an error', e?.message ?? e); }
    }
    // A repo no longer set up here keeps no page.
    for (const name of readdirSync(f.pages)) if (/\.(html|json)$/.test(name) && !out[name.replace(/\.(html|json)$/, '')]) rmSync(join(f.pages, name), { force: true });
    writeJsonAtomic(f.record, { v: VERSION, at: view.at, attempted_at: attempted, failed: null, repos: out });
    return { ran: true, ok: !where.length, pages: repos.length, ...(where.length ? { where: where.join('; ') } : {}), ...(lost.length ? { lost: lost.join('; ') } : {}) };
  } finally { unlock(f.lock); }
}

// A build that never recorded its own end: the supervisor stopped it at its time limit (`reason` 'timeout'),
// or it died saying `detail`. A refresh that has run since `startedAt` leaves nothing to record.
export function recordStopped({ dir = unblockDir(), reason, detail = null, startedAt = null, waitMs = LOCK_WAIT_MS } = {}) {
  const f = filesIn(dir);
  mkdirSync(f.pages, { recursive: true });
  lock(f.lock, { waitMs });
  try {
    if (Date.parse(readRecord(f)?.attempted_at) >= Date.parse(startedAt)) return { ran: false, why: 'superseded' };
    return recordFailed(f, { attempted: startedAt ?? iso(Date.now()), why: reason === 'timeout' ? 'it ran out of time' : 'desk hit an error', detail });
  } finally { unlock(f.lock); }
}

// ---- reading -----------------------------------------------------------------------------------

// What the last refresh left: { failed, repos: [{ slug, name, page, builtAt, failed, old, stale, line }] }. `page`
// is the page's path, null with none; `old` says opening it rebuilds it first, and `stale` that no supervisor
// has rebuilt it.
export function mapState({ dir = unblockDir(), now = Date.now() } = {}) {
  const f = filesIn(dir), rec = readRecord(f);
  return { failed: rec?.failed ?? null, repos: Object.entries(rec?.repos ?? {}).filter(([slug]) => isMapFile(mapFile(slug))).map(([slug, r]) => {
    const file = join(f.pages, mapFile(slug)), builtAt = r.built_at ? Date.parse(r.built_at) : null, age = builtAt == null ? Infinity : now - builtAt;
    return { slug, name: r.name, page: builtAt != null && existsSync(file) ? file : null, builtAt, failed: r.failed ?? rec.failed ?? null, old: age >= REBUILD_MS, stale: age > STALE_MS, line: r.line };
  }) };
}

// The view repo `slug`'s page was last drawn from, { at, name, repo }, or null with none.
export const mapDrawn = (slug, { dir = unblockDir() } = {}) => drawnIn(filesIn(dir), slug);

if (isMain(import.meta.url, process.argv[1])) {
  const [flag, reason, detail = null, startedAt = null] = process.argv.slice(2);
  let r;
  try { r = flag === '--stopped' ? recordStopped({ reason, detail, startedAt }) : refresh({ force: flag === '--force' }); } catch (e) { r = { ran: true, ok: false, where: firstLine(e?.message ?? e) }; }
  console.log(JSON.stringify(r));
}
