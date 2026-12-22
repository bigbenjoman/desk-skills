// Preloading: the reads of the screen about to be opened, put in the window's store (resources.js)
// before it is, from signals the window already has: the Inbox items either side of the
// one open, a row the pointer rests on or keyboard focus lands on, a ticket page's PR tab and a red
// check's log, and a notification's item.
//
// Each read carries X-Desk-Preload, which the server answers from local state and the GitHub mirror only
// (desk/bin/desk-ui-preload.mjs): never a live gh or Jira call, never a needs-you list run. One read goes
// at a time, at the browser's low fetch priority, and a read already held fresh is not read again. A
// preload no longer wanted is cancelled. Where the server says preloading is off on this computer (its
// desk-ui-cache setting), the window preloads nothing more; past its CPU budget, nothing for a while.
import { useEffect, useRef, useState } from 'react';
import { client, FRESH_MS, INBOX_KEY, readUrl } from './resources.js';
import { ticketAt } from './routes.js';

export const PRELOAD_HEADER = 'X-Desk-Preload';
// How long the pointer rests on a row before its screen is preloaded.
export const HOVER_MS = 80;
// How long a screen's list of preloads must stay put before its reads start.
export const SETTLE_MS = 30;
// How long preloading pauses once the server says its CPU budget for the hour is spent.
export const BUDGET_PAUSE_MS = 5 * 60 * 1000;

let stopped = 0; // preloading is off until this time (Infinity once the server says it is off here)
let turn = Promise.resolve(); // one preload read at a time
export const preloading = (now = Date.now()) => now >= stopped;
// For tests: preloading on again, with nothing queued.
export const resetPreload = () => { stopped = 0; turn = Promise.resolve(); };

const enc = encodeURIComponent;
const ticketApi = (slug, key) => `/api/repos/${enc(slug)}/tickets/${enc(key)}`;

// The answer the window holds for `key` while it is a fresh read from the server, else null.
function freshBody(key, now = Date.now()) {
  const q = client.getQueryCache().find({ queryKey: [key], exact: true });
  const d = q?.state.data;
  return d?.ok && !d.saved && !d.kept && now - q.state.dataUpdatedAt < FRESH_MS ? d.body : null;
}
const reading = (key) => client.getQueryCache().find({ queryKey: [key], exact: true })?.state.fetchStatus === 'fetching';

// The answer held for `key`, of any age, or null.
const heldBody = (key) => { const d = client.getQueryData([key]); return d?.ok ? d.body : null; };
// When an answer says it was read at its source (a PR's as_of, the Inbox list's generated_at), else NaN.
const sourceAt = (body) => Date.parse(body?.as_of ?? body?.generated_at ?? '');

// A ticket's reads: its page, then its PR, then each red check's job log.
function ticketReads(api) {
  const logs = (pr) => (pr?.checks ?? []).filter((c) => c.status === 'failed' && c.job_id).map((c) => ({ url: `${api}/pr/jobs/${c.job_id}/log` }));
  return [{ url: api, then: (t) => (t?.pr ? [{ url: `${api}/pr`, live: true, then: logs }] : []) }];
}

// The reads the screen at `path` opens with, as [{ url, key?, live?, always?, then? }]: `key` where the
// screen keeps the answer under another key than its url, `live` where the screen's own read waits on
// GitHub, so a copy is drawn while it is out, `always` where a copy held fresh may still predate what the
// screen opens on, `then(body)` the reads that follow from its answer. A ticket page, a Queue, or an
// Inbox item a notification names; [] for any other screen.
export function readsOf(path, snapshot) {
  if (typeof path !== 'string') return [];
  const repos = snapshot?.repos ?? [];
  const t = ticketAt(path);
  if (t) {
    const repo = repos.find((r) => r.name === t.repo);
    return repo ? ticketReads(ticketApi(repo.slug, t.key)) : [];
  }
  const q = /^\/repos\/([^/]+)$/.exec(path);
  if (q) {
    let id = q[1];
    try { id = decodeURIComponent(id); } catch { /* as it came */ }
    return [{ url: `/api/repos/${enc(id)}` }];
  }
  const item = /^\/inbox\/([^/]+)\/([^/]+)\/[^/]+$/.exec(path);
  if (item && item[1] !== 'repo') {
    let slug, key;
    try { slug = decodeURIComponent(item[1]); key = decodeURIComponent(item[2]); } catch { return []; }
    // A list the window read just before the notification may lack its item.
    return [{ url: '/api/inbox?settle=0', key: INBOX_KEY, always: true }, ...(repos.some((r) => r.slug === slug) ? ticketReads(ticketApi(slug, key)) : [])];
  }
  return [];
}

// One preload read, `r` of readsOf's, into the store: the body now held for it, or null where there is
// none (cancelled, refused, or not held on the server). A copy held fresh is not read again (but for
// `always`), nor is one the window is reading itself (but for `live`, whose copy is drawn until that read
// answers). An answer the window read meanwhile, or one newer at its source, wins.
async function readOne(get, r, signal) {
  const { url, key = url } = r;
  const held = r.always ? null : freshBody(key);
  if (held != null) return held;
  if (reading(key) && !r.live) return heldBody(key);
  const run = turn.then(async () => {
    if (signal.aborted || !preloading()) return null;
    const from = Date.now();
    let d;
    try { d = await readUrl((u) => get(u, { headers: { [PRELOAD_HEADER]: '1' }, signal, priority: 'low' }), url); } catch { return null; }
    if (signal.aborted) return null;
    if (!d.ok) {
      if (d.code === 'preload_off') stopped = Infinity;
      else if (d.code === 'preload_budget') stopped = Date.now() + BUDGET_PAUSE_MS;
      return null;
    }
    if (d.kept) return null;
    const q = client.getQueryCache().find({ queryKey: [key], exact: true });
    if (q && (q.state.dataUpdatedAt > from || (reading(key) && !r.live) || sourceAt(heldBody(key)) > sourceAt(d.body))) return heldBody(key);
    // The window's own read, where one is out, carries on and replaces this copy when it answers.
    client.setQueryData([key], d);
    return d.body;
  });
  turn = run.then(() => {}, () => {});
  return run;
}

// The body held for `key` once no read of it is out (at once where none is), or null once `signal` aborts.
const landed = (key, signal) => new Promise((resolve) => {
  if (signal.aborted || !reading(key)) { resolve(signal.aborted ? null : heldBody(key)); return; }
  const done = () => { off(); signal.removeEventListener('abort', done); resolve(signal.aborted ? null : heldBody(key)); };
  const off = client.getQueryCache().subscribe(() => { if (!reading(key)) done(); });
  signal.addEventListener('abort', done);
});

// Each read, then those that follow from its answer: from the copy first, then from the window's own
// answer where that lands after it. `asked` holds the urls read already, so none is asked for twice.
async function readAll(get, reads, signal, asked = new Set()) {
  for (const r of reads) {
    if (signal.aborted || !preloading()) return;
    if (asked.has(r.url)) continue;
    asked.add(r.url);
    const body = await readOne(get, r, signal);
    if (!r.then) continue;
    if (body != null) await readAll(get, r.then(body), signal, asked);
    const live = await landed(r.key ?? r.url, signal);
    if (live != null && live !== body) await readAll(get, r.then(live), signal, asked);
  }
}

// Preloads the screens at `paths` in turn, until `signal` aborts.
export async function preloadPaths(get, paths, snapshot, signal) {
  for (const p of paths) {
    if (signal.aborted || !preloading()) return;
    await readAll(get, readsOf(p, snapshot), signal);
  }
}

// Preloads `paths` while a screen gives them: any it started is cancelled once the list changes or the
// screen goes. The snapshot read is the one at the time the list changed. They are preloaded again
// whenever `again` moves.
export function usePreload(get, paths, snapshot, again = null) {
  const list = paths.filter(Boolean);
  const key = list.join('\n');
  const snap = useRef(snapshot);
  snap.current = snapshot;
  // The screen's `get` as it is now: a screen may make a new one each render, which moves no preload.
  const now = useRef(get);
  now.current = get;
  useEffect(() => {
    if (!key || !now.current || !preloading()) return undefined;
    const ctrl = new AbortController();
    // A list that moves on within SETTLE_MS (j held down) starts nothing.
    const timer = setTimeout(() => preloadPaths((u, o) => now.current(u, o), key.split('\n'), snap.current, ctrl.signal), SETTLE_MS);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [key, again]);
}

// A list whose rows name the screen they open in `data-preload`: the row the pointer rests on for
// HOVER_MS, or the one keyboard focus lands on, is preloaded, and cancelled once the pointer or focus
// leaves it. -> the handlers to spread on the list's element.
export function useHoverPreload(get, snapshot) {
  const [target, setTarget] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  usePreload(get, target ? [target] : [], snapshot);
  const pathOf = (e) => e.target?.closest?.('[data-preload]')?.dataset.preload ?? null;
  return {
    onPointerOver: (e) => {
      const p = pathOf(e);
      if (p === target) return;
      clearTimeout(timer.current);
      setTarget(null);
      if (p) timer.current = setTimeout(() => setTarget(p), HOVER_MS);
    },
    onPointerLeave: () => { clearTimeout(timer.current); setTarget(null); },
    onFocus: (e) => { const p = pathOf(e); if (p) { clearTimeout(timer.current); setTarget(p); } },
    onBlur: (e) => { if (!e.currentTarget?.contains?.(e.relatedTarget)) setTarget(null); },
  };
}
