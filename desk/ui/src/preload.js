// Preloading (DS-1734): the reads of the screen Ben is about to open, put in the window's store
// (resources.js) before he gets there, from signals he already gives: the Inbox items either side of the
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

// A ticket's reads: its page, then its PR, then each red check's job log.
function ticketReads(api) {
  const logs = (pr) => (pr?.checks ?? []).filter((c) => c.status === 'failed' && c.job_id).map((c) => ({ url: `${api}/pr/jobs/${c.job_id}/log` }));
  return [{ url: api, then: (t) => (t?.pr ? [{ url: `${api}/pr`, then: logs }] : []) }];
}

// The reads the screen at `path` opens with, as [{ url, key?, then? }]: `key` where the screen keeps the
// answer under another key than its url, `then(body)` the reads that follow from its answer. A ticket
// page, a Queue, or an Inbox item a notification names; [] for any other screen.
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
    return [{ url: '/api/inbox?settle=0', key: INBOX_KEY }, ...(repos.some((r) => r.slug === slug) ? ticketReads(ticketApi(slug, key)) : [])];
  }
  return [];
}

// One preload read of `url` into the store under `key`: its body, or null where it was not read (held
// fresh already, cancelled, refused, or not held on the server). A read the window made meanwhile wins.
async function readOne(get, url, key, signal) {
  const held = freshBody(key);
  if (held != null) return held;
  if (reading(key)) return null;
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
    if (q && (q.state.dataUpdatedAt > from || q.state.fetchStatus === 'fetching')) return q.state.data?.ok ? q.state.data.body : null;
    client.setQueryData([key], d);
    return d.body;
  });
  turn = run.then(() => {}, () => {});
  return run;
}

async function readAll(get, reads, signal) {
  for (const r of reads) {
    if (signal.aborted || !preloading()) return;
    const body = await readOne(get, r.url, r.key ?? r.url, signal);
    if (body != null && r.then) await readAll(get, r.then(body), signal);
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
// screen goes. The snapshot read is the one at the time the list changed.
export function usePreload(get, paths, snapshot) {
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
  }, [key]);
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
