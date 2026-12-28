// What a process asks of the GitHub mirror beyond a read of its store and a wait (store.mjs): telling
// it about a write to a PR, asking for a fresh copy, and reading a PR outside the open set. Each asks
// by a request file the daemon (mirror.mjs) serves, so the process itself never reads GitHub.
import * as S from './store.mjs';
import { alive } from '../dir-lock.mjs';

const iso = (ms) => new Date(ms).toISOString();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Tells the mirror a process has written to PR `number`: reads of it are stale until the daemon has
// fetched it again, which it does as soon as it can. -> { slug, number, at, why }
export const touch = (slug, number, { root = S.mirrorRoot(), now = Date.now(), why = 'a write' } = {}) =>
  S.writeRequest(slug, number, { at: iso(now), why }, root);

// Why the daemon cannot serve a request before `deadline` (ms), or null when it may.
function unservable(slug, { root, now, deadline, live }) {
  const down = S.mirrorDown({ root, now, live });
  if (down) return down;
  if (!S.readRepo(slug, root)) return `the mirror does not keep ${slug}`;
  const resume = S.bucketResume(S.readBuckets(root)[S.repoBucket(slug, 'graphql', root)]);
  if (resume > deadline) return `the graphql rate-limit bucket is empty until ${iso(resume)}, past this request's timeout`;
  return null;
}

// Waits, up to `timeoutMs`, for the daemon to store a copy of PR `number` fetched at or after `at`.
// Never past the timeout: an empty rate-limit bucket holds the daemon, not the process asking.
// -> readPr's answer plus { refreshed }, refreshed false with `why` when no such copy came in time.
// A timeout that is not a number of milliseconds, 0 or more, would poll forever: refused before anything is asked.
function checkTimeout(timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new RangeError(`timeoutMs must be a number of milliseconds, 0 or more: ${timeoutMs}`);
}
async function served(slug, number, at, { root, timeoutMs, clock, live, poll, display = false, aged = false }) {
  const deadline = clock() + timeoutMs;
  for (;;) {
    const now = clock(), got = S.storedPr(slug, number, root);
    if (got && Date.parse(got.p.fetched_at) >= Date.parse(at)) return { ...S.prAnswer(slug, number, got.p, { root, now, live }), refreshed: true };
    const cannot = now >= deadline ? `the mirror did not fetch it within ${Math.round(timeoutMs / 1000)}s` : unservable(slug, { root, now, deadline, live });
    if (cannot) {
      const r = S.readPr(slug, number, { root, now, live });
      return { ...(r ?? { value: null, fetched_at: null, source: null, age_s: null, fingerprint: null }), stale: true, why: cannot, refreshed: false };
    }
    // A request the daemon dropped for an older copy (a race with a newer ask) is asked again.
    if (!S.readRequest(slug, number, root)) S.writeRequest(slug, number, { at, why: 'asked again', display, aged }, root);
    await pause(Math.min(poll, Math.max(0, deadline - now)));
  }
}

// Asks the mirror for a copy of PR `number` fetched now or later, and waits for it (see served).
// `display`: asked only to show the PR, so the daemon defers it while the bucket is below the reserve.
// `aged`: asked only because the stored copy is old, so it defers an open PR's then and while the repo's
// hourly budget is spent.
export function refresh(slug, number, { root = S.mirrorRoot(), timeoutMs = 60 * 1000, clock = Date.now, live = alive, poll = 250, why = 'a refresh', display = false, aged = false } = {}) {
  checkTimeout(timeoutMs);
  const { at } = S.writeRequest(slug, number, { at: iso(clock()), why, display, aged }, root);
  return served(slug, number, at, { root, timeoutMs, clock, live, poll, display, aged });
}

// Reads PR `number` from the mirror, fetching it when the store cannot answer: one outside the open
// set (closed, merged, or never seen) is fetched on demand, as is a closed one read over STALE_MS ago,
// and a write notice still waiting is waited for. Never empty: a PR it could not get reads value null
// with `why`. -> readPr's answer, plus { refreshed } when it asked or waited.
export async function read(slug, number, { root = S.mirrorRoot(), timeoutMs = 60 * 1000, clock = Date.now, live = alive, poll = 250 } = {}) {
  checkTimeout(timeoutMs);
  const now = clock(), kept = settledCopy(slug, number, { root, now, live });
  if (kept) return kept;
  const got = S.storedPr(slug, number, root), asked = S.readRequest(slug, number, root);
  if (got && S.asksPast(asked, got.p)) return served(slug, number, asked.at, { root, timeoutMs, clock, live, poll });
  return refresh(slug, number, { root, timeoutMs, clock, live, poll, why: 'a read outside the open set' });
}

// The store's answer for PR `number` where it settles a read with no fetch: no newer copy asked for,
// and the PR in the open set, merged, or read within STALE_MS. Else null. An `aged` request leaves an open
// PR settled: it says the copy is old, which this read takes, and the daemon may hold it for an hour.
export function settledCopy(slug, number, { root = S.mirrorRoot(), now = Date.now(), live = alive } = {}) {
  const got = S.storedPr(slug, number, root), asked = S.readRequest(slug, number, root);
  if (!got || (S.asksPast(asked, got.p) && !(got.open && asked.aged))) return null;
  const settled = got.open || got.p.value?.state === 'MERGED' || now - Date.parse(got.p.fetched_at) <= S.STALE_MS;
  return settled ? S.prAnswer(slug, number, got.p, { root, now, live }) : null;
}

export const status = S.status;
