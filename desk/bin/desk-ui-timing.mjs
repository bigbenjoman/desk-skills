// Server-Timing on every desk-ui read: how long the server worked before it started its answer, and
// whether that answer came from a read it already held.
//   compute;dur=<ms>, cache;desc="hit"|"miss"
// A request runs inside `timeReads`, so a reader anywhere below it says where its answer came from with
// `cached(hit)`: the change feed's model, the PR tab's 60 s read, the Jira tab's 30 s read, the Costs
// callers' 5-minute read, Levers' Merge time fold. It is a hit only when some cache answered and nothing
// was read afresh; a route no cache answers is a miss. A cache that answers only part of a route (the
// Levers files the Inbox adds its lever items from) marks only its misses, never a hit for the route.
// Also the server's watch on its own resident memory, which Health reads.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

export const serverTiming = (ms, hit) => `compute;dur=${ms.toFixed(1)}, cache;desc="${hit ? 'hit' : 'miss'}"`;

// Runs `handle()` for one request; a GET or HEAD answer's headers carry its Server-Timing.
export function timeReads(req, res, handle) {
  const s = { start: process.hrtime.bigint(), cache: null };
  if (req.method === 'GET' || req.method === 'HEAD') {
    const writeHead = res.writeHead;
    res.writeHead = function timedHead(...args) {
      if (!this.headersSent && !this.hasHeader('Server-Timing')) this.setHeader('Server-Timing', serverTiming(Number(process.hrtime.bigint() - s.start) / 1e6, s.cache === true));
      return writeHead.apply(this, args);
    };
  }
  return store.run(s, handle);
}

// What one read inside a request answered from: true for a cache it held, false for a read made afresh.
export function cached(hit) {
  const s = store.getStore();
  if (s) s.cache = s.cache !== false && !!hit;
}

// desk-ui's steady-state memory budget, and how long its resident memory may stay over it before
// Health says so (desk-ui-health.mjs memoryRow).
export const MEMORY_BUDGET = 600 * 1024 * 1024;
export const MEMORY_HOLD_MS = 5 * 60 * 1000;
export const mb = (bytes) => Math.round(bytes / (1024 * 1024));

// The server's resident memory, read by `sample()`. `over()` is { rss, since, budget } once every sample
// since `since`, more than `holdMs` ago, has been over `budget`, else null.
export function memoryWatch({ rss = () => process.memoryUsage.rss(), now = Date.now, budget = MEMORY_BUDGET, holdMs = MEMORY_HOLD_MS } = {}) {
  let since = null, last = 0;
  const sample = () => {
    last = rss();
    if (last <= budget) since = null;
    else since ??= now();
    return last;
  };
  const over = () => (since != null && now() - since > holdMs ? { rss: last, since, budget } : null);
  return { sample, over };
}

// { ms, hit } from a Server-Timing header, or null for one with no compute entry.
export function parseServerTiming(header) {
  const m = /(?:^|,)\s*compute;dur=([\d.]+)/.exec(String(header ?? ''));
  if (!m) return null;
  return { ms: Number(m[1]), hit: /cache;desc="?hit"?/.test(String(header)) };
}
