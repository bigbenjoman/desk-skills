// GitHub reads kept on disk between merge-driver loops, each keyed by something that names one fixed
// answer (a commit SHA, a PR at its head SHA), so a driver looping every minute or two reads each once
// per CACHE_MS instead of once per loop. An entry older than CACHE_MS is read again: a check
// rerun on an unchanged commit, or a PR's file list against a base that moved, shows within that.
//
//   const c = openCache(path);   // path null: nothing kept, every read goes through
//   c.get(key) -> value | undefined, c.set(key, value[, { ttl }]), c.save()
//
// An entry set with its own `ttl` lasts that long instead (base-red's ETags, which a read
// past CACHE_MS sends so that GitHub can answer an unchanged one with a 304).
//
// The file is { <key>: { value, at[, ttl] } }. Two processes writing it at once lose one's new entries, which
// costs a read, never a wrong answer.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './dir-lock.mjs';
import { httpHeader, splitHttp } from './http-answer.mjs';

// Where `repo` (owner/name) keeps its `kind` of cache under the cache directory `dir`, with no suffix, or
// null with no directory or no such repo name.
export const repoCachePath = (dir, kind, repo) => (dir && /^[^/\s]+\/[^/\s]+$/.test(repo ?? '') ? join(dir, kind, repo.replace('/', '__')) : null);

export const CACHE_MS = 30 * 60 * 1000;
// How long a read GitHub failed is remembered: a job's or run's log it would not give once (expired,
// never written) it will not give on the next pass either.
export const FAILED_MS = 24 * 60 * 60 * 1000;
// Whether a failed gh call says nothing about the thing read, so it is tried again rather than
// remembered: a read the machine's budget held (exit 75, never sent), a rate-limit refusal, a server
// error, a connection that did not answer, or a log gh will not give while its run is still going.
export const unreadFailure = (code, text) => code === 75
  || /\brate limit\b|RATE_LIMITED|still in progress|\bHTTP 5\d\d\b|timed? ?out|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|connection (?:reset|refused)|could not resolve/i.test(String(text ?? ''));
// read() -> the value, null where GitHub failed it, or undefined where it went unread (unreadFailure).
// A failure is kept in `cache` under `failed:<key>` for FAILED_MS, and answered null from there with no
// read. -> the value, or null.
export function unlessFailed(cache, key, read) {
  if (cache?.get(`failed:${key}`)) return null;
  const v = read();
  if (v === null && cache) cache.set(`failed:${key}`, true, { ttl: FAILED_MS });
  return v ?? null;
}

// The buffer is set as desk-ci.mjs sets it: past Node's 1 MiB default, spawnSync cuts stdout short.
export const ghRun = (args) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
// How long a kept ETag lasts. It outlives a cache's own entries (CACHE_MS), and is set again on every
// 304, so when those expire a value is read again as a 304, which is not counted, not in full.
export const ETAG_MS = 24 * 60 * 60 * 1000;
// A commit's check runs as condGet reads them, with how many there are in all, so a list longer than its
// one page shows.
export const RUNS_JQ = '{total_count, check_runs: (.check_runs | if type == "array" then map({name, status, conclusion, details_url, html_url, completed_at}) else null end)}';
// One GET of the REST API `path`, sent with the ETag kept in `cache` from its last read: a 304, which
// GitHub does not count against the rate limit, is answered with the value kept beside that ETag. `jq`
// is a gh-side projection, so stdout holds only what `pick` reads (a commit's own read carries every
// file's patch); it gives a subset of the body, in the body's own shape. `pick` turns the body into the
// value returned and kept, keyed by the path and the projection, so a changed projection is never
// answered with a value kept in the old shape. Null when the read failed, a spawn error (a cut stdout) included.
// A value kept under another projection is under another key, so a projection that reads more is read in full.
// `ttl` is how long a value is kept: ETAG_MS, or a function of the value.
export const etagKey = (path, jq = null) => `etag:${path}${jq ? `#${jq}` : ''}`;
const json = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };
export function condGet(path, pick, cache = null, run = ghRun, jq = null, ttl = ETAG_MS) {
  const key = etagKey(path, jq), had = cache?.get(key);
  const keepFor = (v) => (typeof ttl === 'function' ? ttl(v) : ttl);
  const r = run(['api', path, '-i', ...(had?.etag ? ['-H', `If-None-Match: ${had.etag}`] : []), ...(jq ? ['--jq', jq] : [])]);
  if (r?.error) return null;
  const { status, head, body } = splitHttp(r?.stdout);
  if (status === 304 && had) { cache.set(key, had, { ttl: keepFor(had.value) }); return had.value; }
  if (status !== 200) return null;
  const v = pick(json(body)), etag = httpHeader(head, 'etag');
  if (v != null && etag && cache) cache.set(key, { etag, value: v }, { ttl: keepFor(v) });
  return v;
}

export function openCache(path, { now = Date.now(), ttl = CACHE_MS } = {}) {
  let entries = {};
  if (path) {
    try {
      const j = JSON.parse(readFileSync(path, 'utf8'));
      if (j && typeof j === 'object' && !Array.isArray(j)) entries = j;
    } catch { /* no file yet, or unreadable: start empty */ }
  }
  let dirty = false;
  for (const [k, v] of Object.entries(entries)) {
    const at = Date.parse(v?.at);
    const keep = Number.isFinite(v?.ttl) ? v.ttl : ttl;
    if (!v || !Object.hasOwn(v, 'value') || !Number.isFinite(at) || now - at > keep) { delete entries[k]; dirty = true; }
  }
  return {
    get: (key) => (Object.hasOwn(entries, key) ? entries[key].value : undefined),
    set: (key, value, { ttl: own } = {}) => {
      entries[key] = { value, at: new Date(now).toISOString(), ...(Number.isFinite(own) ? { ttl: own } : {}) };
      dirty = true;
    },
    save: () => {
      if (!path || !dirty) return;
      try { writeJsonAtomic(path, entries); dirty = false; } catch { /* a cache that cannot be written only costs reads */ }
    },
  };
}
