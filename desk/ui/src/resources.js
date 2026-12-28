// The window's and the popover's one store of what the server said, keyed by API path (TanStack Query),
// and the copy of it saved to IndexedDB, so a pane opened again, or a window opened cold, draws its last
// answer on its first frame and the server's next answer replaces it in place.
//
// Each read is stored as { ok, body, at } for an answer (ok false with `error` and `code` for a refusal),
// with `saved` while it is still the copy restored from disk. Only answers whose path SAVED allows are
// saved: never a log, a conversation or a terminal.
import { keepPreviousData, notifyManager, QueryClient, skipToken, useQuery } from '@tanstack/react-query';
import { persistQueryClientRestore, persistQueryClientSubscribe } from '@tanstack/react-query-persist-client';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { SNAPSHOT } from './snapshot.js';

// The saved copy's data format. Bump it when a saved answer's shape changes; an install that keeps the
// format keeps the copy, and one that changes it starts empty.
export const FORMAT = '2';
export const CAP_BYTES = 10 * 1024 * 1024;
// A saved answer shown past this age is labelled with the time it was read.
export const FRESH_MS = 60_000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const HELD_MS = 30 * 60 * 1000;
const WRITE_MS = 1000;
const RESTORE_WAIT_MS = 300;

export const SNAPSHOT_KEY = SNAPSHOT;
export const INBOX_KEY = '/api/inbox';
// A Queue's url and a ticket's, each the key its answer is held under: a screen and a preload of it share one.
export const queueUrl = (id) => `/api/repos/${encodeURIComponent(id)}`;
export const ticketUrl = (slug, key) => `${queueUrl(slug)}/tickets/${encodeURIComponent(key)}`;
export const mapUrl = (slug) => `/api/unblock/${encodeURIComponent(slug)}`;
const SAVED = [
  /^\/api\/snapshot$/,
  /^\/api\/repos$/,
  /^\/api\/repos\/[^/]+$/,
  /^\/api\/repos\/[^/]+\/tickets\/[^/]+(\/(pr|jira|cost))?$/,
  /^\/api\/unblock\/[^/]+$/,
  /^\/api\/inbox$/,
  /^\/api\/workers$/,
  /^\/api\/health$/,
  /^\/api\/decisions$/,
  /^\/api\/levers\/[^/]+$/,
  /^\/api\/costs\?[^/]*$/,
  /^\/api\/subscriptions$/,
  /^\/api\/models\?[^/]*$/,
  /^\/api\/sources(\?[^/]*)?$/,
  /^\/api\/settings\/repos$/,
];
export const saves = (key) => typeof key === 'string' && SAVED.some((re) => re.test(key));

// An answer reaches its screens as soon as it is read, as a screen's own setState did, not a timer tick
// later (TanStack's default), so the screen never draws a frame from a read that has already answered.
notifyManager.setScheduler(queueMicrotask);

export const newClient = () => new QueryClient({
  defaultOptions: {
    // An answer no screen has shown for HELD_MS leaves memory; its saved copy stays on disk. Each read is a
    // new answer object, unshared with the last: screens tell a read that landed by its identity (a moved
    // row settling, a Try again ending), and an unchanged answer is still a read that landed.
    queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, gcTime: HELD_MS, staleTime: 0, structuralSharing: false },
  },
});
export const client = newClient();

// How many reads have gone out. A read's `at` above this number went out after it was taken, so a write's
// caller can tell a read that may predate the write from one that cannot. A saved read's `at` is 0.
let started = 0;
export const readsStarted = () => started;

// The header on an answer the window's fetch gave from its own kept copy because the server could not be
// reached (App.jsx useKeptReads), holding when that was read in ms: drawn like any answer, but never saved, so
// the saved copy keeps the time it was really read.
export const KEPT_HEADER = 'X-Desk-Kept';

// One read of `url`: the answer, or the server's refusal. With no answer it throws, so the read before it,
// and when that was read, stay as they were (the query's error says the last try went unanswered).
export async function readUrl(get, url) {
  const at = ++started;
  const r = await get(url);
  const body = await r.json();
  if (!r.ok) return { ok: false, at, error: body?.error?.message ?? null, code: body?.error?.code ?? null };
  const kept = r.headers?.get?.(KEPT_HEADER);
  return kept ? { ok: true, body, at, kept: true, readAt: Number(kept) } : { ok: true, body, at };
}

// readUrl for a list the server gives a page at a time: the first page's answer, holding every page's items. A list
// that changed between two pages is read from its start again, and a page refused for asking too fast is asked for
// again after `waitMs`; either still refused after TRIES is the answer.
const TRIES = 3;
export async function readPages(get, url, { waitMs = 1000 } = {}) {
  let first = null, items = [], cursor = null, tries = 0;
  for (;;) {
    const d = await readUrl(get, cursor ? `${url}${url.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : url);
    if (!d.ok) {
      if (!['cursor_stale', 'rate_limit'].includes(d.code) || ++tries >= TRIES) return d;
      if (d.code === 'rate_limit') await new Promise((ok) => { setTimeout(ok, waitMs); });
      else { first = null; items = []; cursor = null; }
      continue;
    }
    first ??= d;
    items = items.concat(d.body.items ?? []);
    cursor = d.body.next ?? null;
    if (!cursor) return { ...first, ...(d.kept ? { kept: true } : {}), body: { ...first.body, items, next: null } };
  }
}

// `read` for a snapshot whose answer says whether it can be trusted (`state`). With one that cannot, or none, the last the
// window holds that could stays, with when it was read: `url`'s own (this throws), else the newest of a url that is the
// same to `plain`, given as a kept copy (`why` as useRead's `unanswered`).
export const readTrusted = (read, plain) => async (get, url) => {
  let d = null, error = null;
  try { d = await read(get, url); } catch (e) { error = e; }
  if (d && d.body?.state !== 'unreadable') return d;
  error ??= Object.assign(new Error(`${url} cannot be trusted`), { code: 'unreadable' });
  const at = (q) => q.state.data.readAt ?? q.state.dataUpdatedAt;
  const held = client.getQueryCache().getAll().filter((q) => q.state.data?.body?.state === 'current' && plain(q.queryKey[0]) === plain(url));
  if (held.some((q) => q.queryKey[0] === url)) throw error;
  const other = held.sort((a, b) => at(b) - at(a))[0];
  if (other) return { ...other.state.data, kept: true, why: d ? 'unreadable' : 'offline', readAt: at(other) };
  if (d) return d;
  throw error;
};

// Whether the last read of `url` gave no usable answer, whatever is still held for it.
export const readFailed = (url) => { const q = client.getQueryState([url]); return !q || q.status === 'error' || !!q.data?.kept || q.data?.ok === false || q.data?.body?.state === 'unreadable'; };

// The query for `url` (none while it is null): read when a screen shows it, an answer already held drawn
// meanwhile, and read again whenever `again` or `get` moves. Two screens reading one url share the read.
// With `keep`, the answer for the url before stays while the new url is read (isPlaceholderData); an
// answer younger than `fresh` ms is not read again as a screen opens. `read` is how it is read (readPages).
export function useResource(get, url, again, { keep = false, fresh = 0, read = readUrl } = {}) {
  const now = useRef(get);
  now.current = get;
  const q = useQuery({
    queryKey: [url],
    queryFn: url ? async () => notOlder(url, await read(now.current, url)) : skipToken,
    placeholderData: keep ? keepPreviousData : undefined,
    staleTime: fresh,
  }, client);
  const was = useRef({ get, again });
  useEffect(() => {
    if (Object.is(was.current.get, get) && Object.is(was.current.again, again)) return;
    was.current = { get, again };
    // A read already out may predate what moved, so a new one replaces it.
    if (url) readAgain(url);
  }, [get, again]);
  return usePresented(q, url);
}

// An answer that is the server's refusal: an HTTP refusal, a body carrying `error`, or a source's state
// `error` or `auth` (a sign-in to fix). It says why in the server's own words.
export const refusal = (d) => !!d && (d.ok === false || !!d.body?.error || ['error', 'auth'].includes(d.body?.state));

// An answer that is the pass's stand-in for GitHub's (a `source` of pass with its note): no answer from GitHub.
export const fallbackOf = (d) => d?.body?.source === 'pass' && !!d.body.note;

// Keep the last value where no answer came: a lost connection (isError), the window's kept copy (`kept`),
// or GitHub's pass fallback over a value read from GitHub. A refusal is an answer, so it is passed through,
// and the pane shows the server's words (a sign-in to fix, a ticket Jira has not got) rather than the
// value it replaces; the value held before it is dropped.
export function usePresented(q, url) {
  const held = useRef(null);
  const was = useRef(url);
  if (was.current !== url) { held.current = null; was.current = url; }
  const refused = refusal(q.data);
  const fallback = fallbackOf(q.data);
  if (refused && !q.isError) held.current = null;
  if (q.data?.ok && !refused && !q.data.kept && !q.isPlaceholderData && (!fallback || !held.current)) held.current = { data: q.data, at: q.dataUpdatedAt };
  const failed = q.isError || q.data?.kept || fallback;
  return failed && held.current ? { ...q, data: held.current.data, dataUpdatedAt: held.current.at, isError: true }
    : q;
}

// Reads `url` again now, dropping a read of it already out, whose answer may predate the reason for this
// one. TanStack's own refetch drops it only once the url has an answer; before that it hands back the read
// already out, so the newer read would never go.
export function readAgain(url) {
  const query = client.getQueryCache().find({ queryKey: [url], exact: true });
  if (query?.state.fetchStatus === 'fetching') query.cancel({ silent: true });
  return client.refetchQueries({ queryKey: [url], exact: true, type: 'active' }, { cancelRefetch: true });
}

// What the window holds for `url` now (its body once answered), and a body the page read itself put there.
export const savedBody = (url, c = client) => { const d = c.getQueryData([url]); return d?.ok ? d.body : null; };
export const remember = (url, body, c = client) => c.setQueryData([url], { ok: true, body, at: started });
// remember for a write's answer that holds `url`'s new body: a read of it already out may predate the write,
// so it is dropped first. `wroteAt` says when, as the window's kept copy of the last read does not have it.
export async function replaceHeld(url, body) {
  await client.cancelQueries({ queryKey: [url], exact: true });
  client.setQueryData([url], { ok: true, body, at: started, wroteAt: Date.now() });
}
// A read's answer `d`, or what a write left for `url` where `d` is a kept copy read before that write.
function notOlder(url, d) {
  const held = d.kept ? client.getQueryData([url]) : null;
  return held?.wroteAt >= d.readAt ? { ...held, kept: true, readAt: held.wroteAt } : d;
}
// remember for a screen that read `url` itself: the body of its answer `r`, never saved when the window's
// fetch gave it from its kept copy (KEPT_HEADER), as readUrl's answers are not.
export const rememberAnswer = (url, r, body) =>
  (r.headers?.get?.(KEPT_HEADER) ? client.setQueryData([url], { ok: true, body, at: started, kept: true }) : remember(url, body));
// When the copy held for `url` was read, while it is still the one restored from disk; else null.
export const savedAt = (url) => { const q = client.getQueryCache().find({ queryKey: [url], exact: true }); return q?.state.data?.saved ? q.state.dataUpdatedAt : null; };

// The body held for `url`, followed as other reads replace it, with no read of its own: for a screen that
// reads `url` in its own way and puts the answer here (remember). It counts as shown, for useSavedShown.
export function useSaved(url) {
  const { data } = useQuery({ queryKey: [url], queryFn: skipToken }, client);
  return data?.ok ? data.body : null;
}

// The oldest time a saved copy now on screen was read, once it is past FRESH_MS, else null: the frame's
// "As of". A copy stops counting once the server's answer replaces it.
export function oldestShown(c = client, now = Date.now()) {
  let oldest = null;
  for (const q of c.getQueryCache().getAll()) {
    if (!q.getObserversCount() || !q.state.data?.saved) continue;
    const at = q.state.dataUpdatedAt;
    if (now - at > FRESH_MS && (oldest == null || at < oldest)) oldest = at;
  }
  return oldest;
}
export const useSavedShown = (c = client, now = Date.now()) =>
  useSyncExternalStore((fn) => c.getQueryCache().subscribe(fn), () => oldestShown(c, now));

// Where each screen was left in this window (a scroll position, a Queue's view), one Map per `name`, so
// one opened again is drawn as it was left. History saves these small values across a window reload.
const places = new Map();
export const place = (name) => { if (!places.has(name)) places.set(name, new Map()); return places.get(name); };
export const forgetPlaces = () => { for (const m of places.values()) m.clear(); };
export const savedPlaces = () => Object.fromEntries([...places].map(([name, m]) => [name, [...m]]));
export function restorePlaces(saved = {}) {
  for (const [name, rows] of Object.entries(saved)) for (const [key, value] of rows) place(name).set(key, value);
}

// ---- the saved copy -----------------------------------------------------------------------------

// Which saved answers to drop so the rest fit in `cap` bytes, the newest kept and the oldest dropped: the
// first that does not fit and every one older. [{ hash, at, size }] -> hashes.
export function overCap(records, cap = CAP_BYTES) {
  const out = [];
  let total = 0;
  for (const r of [...records].sort((a, b) => b.at - a.at)) {
    if (out.length || total + r.size > cap) out.push(r.hash);
    else total += r.size;
  }
  return out;
}

const bytes = (s) => new TextEncoder().encode(s).length;

// The saved copy in IndexedDB: one record per answer in `saved` (its JSON) and `meta` ({ at, size }), so
// the window and the popover, which share the database, each write only their own answers, and the cap is
// read from every page's. Null where IndexedDB cannot be opened.
export function idbStore(name = `desk-resources-v${FORMAT}`, idb = globalThis.indexedDB) {
  if (!idb) return null;
  let db = null;
  const open = () => (db ??= new Promise((ok, fail) => {
    const req = idb.open(name, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('saved'); req.result.createObjectStore('meta'); };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  }));
  const tx = async (mode, fn) => {
    const d = await open();
    return new Promise((ok, fail) => {
      const t = d.transaction(['saved', 'meta'], mode);
      const out = fn(t.objectStore('saved'), t.objectStore('meta'));
      t.oncomplete = () => ok(out?.result ?? out);
      t.onerror = () => fail(t.error);
      t.onabort = () => fail(t.error);
    });
  };
  const keyed = (req) => new Promise((ok, fail) => { req.onsuccess = () => ok(req.result); req.onerror = () => fail(req.error); });
  return {
    async all() {
      const d = await open();
      const t = d.transaction(['saved'], 'readonly').objectStore('saved');
      const [keys, values] = await Promise.all([keyed(t.getAllKeys()), keyed(t.getAll())]);
      return keys.map((hash, i) => ({ hash, json: values[i] }));
    },
    async meta() {
      const d = await open();
      const t = d.transaction(['meta'], 'readonly').objectStore('meta');
      const [keys, values] = await Promise.all([keyed(t.getAllKeys()), keyed(t.getAll())]);
      return keys.map((hash, i) => ({ hash, ...values[i] }));
    },
    put: (rows) => tx('readwrite', (s, m) => {
      for (const r of rows) {
        const current = m.get(r.hash);
        current.onsuccess = () => {
          if ((current.result?.at ?? -1) > r.at) return;
          s.put(r.json, r.hash);
          m.put({ at: r.at, size: r.size }, r.hash);
        };
      }
    }),
    del: (hashes) => tx('readwrite', (s, m) => { for (const h of hashes) { s.delete(h); m.delete(h); } }),
    clear: () => tx('readwrite', (s, m) => { s.clear(); m.clear(); }),
  };
}

// TanStack's persister over `store` (idbStore's methods): writes each saved answer that changed, at most
// once a `writeMs`, then drops the oldest past `cap`. A restored answer's `at` is 0 and it is `saved`.
export function savedCopy(store, { cap = CAP_BYTES, writeMs = WRITE_MS } = {}) {
  const written = new Map(); // hash -> the dataUpdatedAt last written
  const latest = new Map(); // hash -> the newest query seen, even if a history visit draws an older one
  let next = null, timer = null, busy = Promise.resolve();
  const flush = async () => {
    timer = null;
    const held = next;
    next = null;
    if (!held) return;
    const rows = [];
    for (const q of held.clientState.queries) {
      if ((written.get(q.queryHash) ?? -1) >= q.state.dataUpdatedAt) continue;
      const json = JSON.stringify({ ...q, state: { ...q.state, data: { ...q.state.data, at: 0 } } });
      rows.push({ hash: q.queryHash, at: q.state.dataUpdatedAt, size: bytes(json), json });
    }
    if (!rows.length) return;
    try {
      await store.put(rows);
      for (const r of rows) { written.set(r.hash, r.at); latest.delete(r.hash); }
      const drop = overCap(await store.meta(), cap);
      if (drop.length) await store.del(drop);
    } catch { /* a full or refused database only loses the copy */ }
  };
  return {
    persistClient(c) {
      for (const q of c.clientState.queries) {
        // Evicting a disk record must not make an unchanged, older memory answer a new write.
        if ((written.get(q.queryHash) ?? -1) >= q.state.dataUpdatedAt) continue;
        const held = latest.get(q.queryHash);
        if (!held || q.state.dataUpdatedAt >= held.state.dataUpdatedAt) latest.set(q.queryHash, q);
      }
      next = { ...c, clientState: { ...c.clientState, queries: [...latest.values()] } };
      if (!timer) timer = setTimeout(() => { busy = busy.then(flush); }, writeMs);
    },
    async restoreClient() {
      const queries = [];
      for (const { hash, json } of await store.all()) {
        try {
          const q = JSON.parse(json);
          if (!q.state?.data || Date.now() - q.state.dataUpdatedAt > MAX_AGE_MS) continue;
          q.state.data = { ...q.state.data, at: 0, saved: true };
          written.set(hash, q.state.dataUpdatedAt);
          queries.push(q);
        } catch { /* unreadable: left out */ }
      }
      if (!queries.length) return undefined;
      return { timestamp: Date.now(), buster: FORMAT, clientState: { mutations: [], queries } };
    },
    async removeClient() { written.clear(); latest.clear(); try { await store.clear(); } catch { /* nothing to clear */ } },
    flush: () => { if (timer) { clearTimeout(timer); timer = null; busy = busy.then(flush); } return busy; },
  };
}

const dehydrateOptions = { shouldDehydrateQuery: (q) => q.state.status === 'success' && q.state.data?.ok === true && !q.state.data.kept && saves(q.queryKey[0]) };

// Restores the saved copy into `c`, waiting at most `waitMs`, then saves every change from then on: the
// persister, whose stop() ends the saving, or null with nowhere to save.
export async function restoreSaved({ c = client, store = idbStore(), waitMs = RESTORE_WAIT_MS, cap, writeMs } = {}) {
  if (!store) return null;
  const persister = savedCopy(store, { cap, writeMs });
  const options = { queryClient: c, persister, buster: FORMAT, maxAge: MAX_AGE_MS, dehydrateOptions };
  let timer;
  try {
    await Promise.race([persistQueryClientRestore(options), new Promise((ok) => { timer = setTimeout(ok, waitMs); })]);
  } catch { /* nothing restored */ }
  clearTimeout(timer);
  persister.stop = persistQueryClientSubscribe(options);
  return persister;
}

// An evicted history visit reads only its own answers back from disk. A newer answer already in memory
// stays authoritative; the visit's refresh replaces the restored copy in place.
export async function restoreSavedKeys(keys, { c = client, store = idbStore() } = {}) {
  if (!store || !keys.length) return [];
  const restored = await savedCopy(store).restoreClient();
  const wanted = new Set(keys.map((key) => JSON.stringify(key)));
  const reads = [];
  for (const q of restored?.clientState.queries ?? []) {
    if (!wanted.has(q.queryHash)) continue;
    const current = c.getQueryCache().find({ queryKey: q.queryKey, exact: true });
    if (current?.state.data && current.state.dataUpdatedAt >= q.state.dataUpdatedAt) continue;
    c.setQueryData(q.queryKey, q.state.data, { updatedAt: q.state.dataUpdatedAt });
    reads.push({ key: q.queryKey, data: q.state.data, at: q.state.dataUpdatedAt });
  }
  return reads;
}
