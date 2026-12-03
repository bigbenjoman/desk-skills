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
  const m = S.readMirror(root);
  if (!S.daemonRunning(m, { now, live })) return 'no mirror daemon is running';
  if (m.on === false) return 'the mirror is off on this computer (machine profile row github-mirror)';
  if (!S.readRepo(slug, root)) return `the mirror does not keep ${slug}`;
  const b = S.readBuckets(root).graphql;
  const resume = b?.remaining === 0 ? (b.resume_at ? Date.parse(b.resume_at) : b.reset * 1000) : NaN;
  if (resume > deadline) return `the graphql rate-limit bucket is empty until ${iso(resume)}, past this request's timeout`;
  return null;
}

// Waits, up to `timeoutMs`, for the daemon to store a copy of PR `number` fetched at or after `at`.
// Never past the timeout: an empty rate-limit bucket holds the daemon, not the process asking.
// -> readPr's answer plus { refreshed }, refreshed false with `why` when no such copy came in time.
async function served(slug, number, at, { root, timeoutMs, clock, live, poll }) {
  const deadline = clock() + timeoutMs;
  for (;;) {
    const now = clock(), got = S.storedPr(slug, number, root);
    if (got && Date.parse(got.p.fetched_at) >= Date.parse(at)) return { ...S.readPr(slug, number, { root, now, live }), refreshed: true };
    const cannot = now >= deadline ? `the mirror did not fetch it within ${Math.round(timeoutMs / 1000)}s` : unservable(slug, { root, now, deadline, live });
    if (cannot) {
      const r = S.readPr(slug, number, { root, now, live });
      return { ...(r ?? { value: null, fetched_at: null, source: null, age_s: null, fingerprint: null }), stale: true, why: cannot, refreshed: false };
    }
    // A request the daemon dropped for an older copy (a race with a newer ask) is asked again.
    if (!S.readRequest(slug, number, root)) S.writeRequest(slug, number, { at, why: 'asked again' }, root);
    await pause(Math.min(poll, Math.max(0, deadline - now)));
  }
}

// Asks the mirror for a copy of PR `number` fetched now or later, and waits for it (see served).
export function refresh(slug, number, { root = S.mirrorRoot(), timeoutMs = 60 * 1000, clock = Date.now, live = alive, poll = 250, why = 'a refresh' } = {}) {
  const { at } = S.writeRequest(slug, number, { at: iso(clock()), why }, root);
  return served(slug, number, at, { root, timeoutMs, clock, live, poll });
}

// Reads PR `number` from the mirror, fetching it when the store cannot answer: one outside the open
// set (closed, merged, or never seen) is fetched on demand, as is a closed one read over STALE_MS ago,
// and a write notice still waiting is waited for. Never empty: a PR it could not get reads value null
// with `why`. -> readPr's answer, plus { refreshed } when it asked or waited.
export async function read(slug, number, { root = S.mirrorRoot(), timeoutMs = 60 * 1000, clock = Date.now, live = alive, poll = 250 } = {}) {
  const now = clock(), got = S.storedPr(slug, number, root), asked = S.readRequest(slug, number, root);
  if (got && S.asksPast(asked, got.p)) return served(slug, number, asked.at, { root, timeoutMs, clock, live, poll });
  const settled = got && (got.open || got.p.value?.state === 'MERGED' || now - Date.parse(got.p.fetched_at) <= S.STALE_MS);
  if (settled) return S.readPr(slug, number, { root, now, live });
  return refresh(slug, number, { root, timeoutMs, clock, live, poll, why: 'a read outside the open set' });
}

export const status = S.status;
