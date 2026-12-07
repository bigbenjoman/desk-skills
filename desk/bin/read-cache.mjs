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
import { readFileSync } from 'node:fs';
import { writeJsonAtomic } from './dir-lock.mjs';

export const CACHE_MS = 30 * 60 * 1000;
// How long a read GitHub failed is remembered: a job's or run's log it would not give once (expired,
// never written) it will not give on the next pass either.
export const FAILED_MS = 24 * 60 * 60 * 1000;
// Whether a failed gh call says nothing about the thing read, so it is tried again rather than
// remembered: a read the machine's budget held (exit 75, never sent), a rate-limit refusal, a server
// error or a connection that did not answer.
export const unreadFailure = (code, text) => code === 75
  || /\brate limit\b|RATE_LIMITED|\bHTTP 5\d\d\b|timed? ?out|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|connection (?:reset|refused)|could not resolve/i.test(String(text ?? ''));
// read() -> the value, null where GitHub failed it, or undefined where it went unread (unreadFailure).
// A failure is kept in `cache` under `failed:<key>` for FAILED_MS, and answered null from there with no
// read. -> the value, or null.
export function unlessFailed(cache, key, read) {
  if (cache?.get(`failed:${key}`)) return null;
  const v = read();
  if (v === null && cache) cache.set(`failed:${key}`, true, { ttl: FAILED_MS });
  return v ?? null;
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
