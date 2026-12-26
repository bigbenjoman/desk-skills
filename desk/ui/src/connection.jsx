import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { readsStarted, remember, savedAt, savedBody, SNAPSHOT_KEY, useResource } from './resources.js';
import { loadSnapshot } from './snapshot.js';
import { keep, kept, saveKept } from './kept.js';
import { plural, short } from './words.js';

const RETRY_S = 5;
const SAVE_MS = 1000;
const BLOCKED = {
  unreachable: "Can't change anything until the server is back.",
  restarting: "Can't change anything until the server is back.",
  'signed-out': 'Sign in first: re-run install.sh in Terminal.',
};
// Why writes are off in `view`, or null when they are allowed.
export const blockedIn = (view) => BLOCKED[view] ?? null;
const RECONNECTED = 'Reconnected. Showing live data.';
// Kept for this window only: the server was unreachable when it last looked. Desk.app reloads the page
// once a restarted server signs it in again, so the reconnect toast is shown by the page that loads then.
const DOWN = 'desk:down';
// Kept across reloads: the checkout install.sh ran from, for the not-signed-in body's command.
const CHECKOUT = 'desk:checkout';
// Kept for this window only: the server said it is restarting after an update ('1'), or Restart Desk
// asked it to ('asked'), so losing it is that.
const RESTARTING = 'desk:restarting';
export const expectRestart = (on) => keep('sessionStorage', RESTARTING, on ? 'asked' : null);
export const restartAsked = () => kept('sessionStorage', RESTARTING) === 'asked';
// §2.7's release toast; the toast draws its own ✓.
export const releasedText = (sha, commits) =>
  `Desk updated to ${short(sha)}${Number.isInteger(commits) && commits > 0 ? ` (${plural(commits, 'commit')})` : ''}. Supervisors move to it by themselves.`;

// The window's view of the server:
//   view      loading | app | unreachable | restarting | signed-out | not-installed | first-run;
//             restarting is unreachable after the server said it restarts after an update, or after
//             Restart Desk: the frame stays, with its banner, in place of the unreachable card
//   app       { updated, failed }: a newer app build than this page's is served (updated), and the
//             source hash of a build that failed at install (failed), from /api/meta and the `server` event
//   snapshot  the last one read (or kept from an earlier load), null for none
//   saved     when the snapshot showing was read, while it is the copy an earlier window saved; else null
//   setup     /api/setup's answer, null until one is read
//   checkout  the checkout install.sh ran from, null when never read
//   attempt   how many tries in a row the server did not answer
//   left      seconds until the next try while unreachable
//   toast     the one toast showing, or null
// `get` is fetch and `Events` EventSource; `tickMs` is one second of the countdown.
export function useConnection({ get = (u, o) => fetch(u, o), Events = globalThis.EventSource, tickMs = 1000 } = {}) {
  // The first frame draws the snapshot the window saved last (resources.js), before /api/setup answers.
  const cur = useRef(null);
  cur.current ??= { view: 'loading', snapshot: savedBody(SNAPSHOT_KEY), saved: savedAt(SNAPSHOT_KEY), setup: null, checkout: kept('localStorage', CHECKOUT),
    attempt: 0, left: 0, toast: null, app: { updated: false, failed: null } };
  const [state, setState] = useState(cur.current);
  const live = useRef(false);
  const t = useRef({ tick: null, due: false, again: null, toast: null, stream: null, checking: null, save: null });
  // The app build and installed commit this page loaded with, from the first /api/meta it read.
  const base = useRef(null);
  const set = (patch) => {
    if (!live.current) return;
    const was = cur.current.snapshot;
    cur.current = { ...cur.current, ...(typeof patch === 'function' ? patch(cur.current) : patch) };
    setState(cur.current);
    if (cur.current.snapshot !== was && !cur.current.saved) keepSnapshot();
  };
  // A snapshot the server gave is saved for the next window, at most once a second.
  const saveSnapshot = () => {
    clearTimeout(t.current.save);
    t.current.save = null;
    if (cur.current.snapshot && !cur.current.saved) remember(SNAPSHOT_KEY, cur.current.snapshot);
  };
  function keepSnapshot() {
    t.current.save ??= setTimeout(saveSnapshot, SAVE_MS);
  }

  const closeStream = () => { t.current.stream?.close(); t.current.stream = null; };
  const stopTicking = () => { clearInterval(t.current.tick); clearTimeout(t.current.again); t.current.tick = null; t.current.again = null; t.current.due = false; };
  const toast = (text) => {
    clearTimeout(t.current.toast);
    set({ toast: text });
    t.current.toast = setTimeout(() => set({ toast: null }), 5 * tickMs);
  };

  // The server did not answer: show the snapshot held (the copy saved last, until the server gave one),
  // and try again every RETRY_S seconds.
  function down() {
    closeStream();
    keep('sessionStorage', DOWN, '1');
    const view = kept('sessionStorage', RESTARTING) != null ? 'restarting' : 'unreachable';
    // The unreachable card unmounts the screens: what they keep is written first, so the page Desk.app
    // reloads once the server is back, or the screen mounted again, takes it.
    if (view === 'unreachable') saveKept();
    if (!live.current) return;
    // The countdown starts once this attempt is drawn (the effect below), so its first second is never
    // spent rendering the card that shows it.
    t.current.due = true;
    set((s) => ({ view, attempt: s.attempt + 1, left: RETRY_S, toast: null }));
  }
  useEffect(() => {
    if (!t.current.due || !live.current) return;
    t.current.due = false;
    t.current.tick = setInterval(() => {
      const left = cur.current.left - 1;
      set({ left: Math.max(0, left) });
      if (left <= 0) check();
    }, tickMs);
  }, [state.attempt]);

  async function look() {
    stopTicking();
    let r;
    try { r = await get('/api/setup'); } catch { return down(); }
    // A restarted server knows no session: Desk.app signs in again and reloads the page, after the
    // signed-out card has unmounted the screens, so what they keep is written first.
    if (r.status === 401) { closeStream(); saveKept(); return set({ view: 'signed-out' }); }
    let setup = null;
    if (r.status === 200) { try { setup = await r.json(); } catch { setup = null; } }
    if (setup?.checkout) keep('localStorage', CHECKOUT, setup.checkout);
    const back = kept('sessionStorage', DOWN) != null;
    let view = 'app', snapshot = null;
    if (setup?.installed === false) view = 'not-installed';
    else if (setup?.repos === 0) view = 'first-run';
    else {
      try { snapshot = await loadSnapshot({ get }); } catch { return down(); }
    }
    // Desk with no snapshot read is the server answering without its data: not yet reconnected.
    const reconnected = view !== 'app' || snapshot != null;
    if (reconnected) { keep('sessionStorage', DOWN, null); keep('sessionStorage', RESTARTING, null); }
    set((s) => ({ view, setup, attempt: 0, left: 0, checkout: setup?.checkout ?? s.checkout, snapshot: snapshot ?? s.snapshot, saved: snapshot ? null : s.saved }));
    if (back && reconnected) toast(RECONNECTED);
    if (view === 'app') readMeta();
    openStream();
  }

  // What the server says of the app build and the installed commit (/api/meta, the `server` event).
  async function readMeta() {
    let m = null;
    try { const r = await get('/api/meta'); if (r.status === 200) m = await r.json(); } catch { m = null; }
    if (m) heard(m);
  }
  function heard(m) {
    if (!m || typeof m !== 'object') return;
    const build = typeof m.app?.build === 'string' ? m.app.build : null;
    const failed = typeof m.app?.failed === 'string' ? m.app.failed : null;
    base.current ??= { build, installed: m.installed ?? null };
    if (m.restarting) keep('sessionStorage', RESTARTING, '1');
    if (m.released && typeof m.installed === 'string' && m.installed !== base.current.installed) {
      base.current.installed = m.installed;
      toast(releasedText(m.installed, m.released.commits));
    }
    set((s) => ({ app: { updated: s.app.updated || (build != null && build !== base.current.build), failed } }));
  }
  // One look at a time; a look asked for while one runs is that one.
  function check() {
    t.current.checking ??= look().finally(() => { t.current.checking = null; });
    return t.current.checking;
  }

  // The change stream is how the window hears that the server stopped: an error is a reason to look,
  // at once for a stream that was open, and after RETRY_S seconds for one the server refused to open,
  // so a server answering everything but its stream is not asked again in a loop.
  function openStream() {
    if (!Events || t.current.stream || !live.current) return;
    const es = new Events('/api/events');
    t.current.stream = es;
    let opened = false;
    es.onopen = () => { opened = true; };
    // The Inbox's held list figures (`inbox`) come with /api/snapshot and their own event, not the
    // stream's snapshot, so a snapshot keeps the ones held.
    es.addEventListener('snapshot', (e) => { opened = true; try { const s = JSON.parse(e.data); set((c) => ({ snapshot: c.snapshot?.inbox && !s.inbox ? { ...s, inbox: c.snapshot.inbox } : s, saved: null })); } catch { /* not JSON */ } });
    // A repo set up from the first-run list ends the list: with no batch yet it shows in `home`'s
    // no_batch, and once it has one, as a `repo`.
    const firstRunEnds = () => { if (cur.current.view === 'first-run') check(); };
    // Each change also lands on the snapshot held: `home` carries the machine-wide figures, `repo` one
    // repo's row (null once it has gone), in place.
    const onto = (e, fn) => {
      firstRunEnds();
      try { const d = JSON.parse(e.data); set((s) => (s.snapshot ? { snapshot: fn(s.snapshot, d) } : {})); } catch { /* not JSON */ }
    };
    es.addEventListener('server', (e) => { try { heard(JSON.parse(e.data)); } catch { /* not JSON */ } });
    es.addEventListener('home', (e) => onto(e, (s, d) => ({ ...s, ...d })));
    es.addEventListener('inbox', (e) => onto(e, (s, d) => ({ ...s, inbox: d })));
    es.addEventListener('models.changed', (e) => onto(e, (s, d) => ({ ...s, models: d })));
    es.addEventListener('repo', (e) => onto(e, (s, { slug, summary }) => {
      const repos = s.repos ?? [];
      const at = repos.findIndex((r) => r.slug === slug);
      if (!summary) return { ...s, repos: repos.filter((r) => r.slug !== slug) };
      return { ...s, repos: at < 0 ? [...repos, summary] : repos.map((r, i) => (i === at ? summary : r)) };
    }));
    // `tickets` is one repo's rows that moved: each in `upsert` replaces the row with its key, or joins
    // the end, and each key in `remove` leaves.
    es.addEventListener('tickets', (e) => onto(e, (s, { slug, upsert = [], remove = [] }) => {
      const was = s.tickets?.[slug] ?? [];
      const moved = new Map(upsert.map((t) => [t.key, t]));
      const gone = new Set(remove);
      const rows = [...was.filter((t) => !gone.has(t.key)).map((t) => moved.get(t.key) ?? t), ...upsert.filter((t) => !was.some((w) => w.key === t.key))];
      return { ...s, tickets: { ...s.tickets, [slug]: rows } };
    }));
    es.onerror = () => {
      if (t.current.stream !== es) return;
      closeStream();
      if (opened) check();
      else t.current.again = setTimeout(check, RETRY_S * tickMs);
    };
  }

  useEffect(() => {
    live.current = true;
    check();
    // A snapshot still waiting to be saved is saved now, so the window's next page draws it.
    return () => { live.current = false; stopTicking(); closeStream(); clearTimeout(t.current.toast); if (t.current.save) saveSnapshot(); };
  }, []);

  const retry = useCallback(() => { check(); }, []);
  const dismiss = useCallback(() => set({ toast: null }), []);
  return { ...state, retry, dismiss };
}

export { readsStarted };

// A count that moves only when one of `parts` is no longer the same value it was, for useRead's
// `again`: the events replace only the slices they change, so a pane keyed on its own slices is not
// read again for another repo's event.
export function useMoved(...parts) {
  const was = useRef({ parts, n: 0 });
  if (parts.length !== was.current.parts.length || parts.some((p, i) => !Object.is(p, was.current.parts[i]))) {
    was.current = { parts, n: was.current.n + 1 };
  }
  return was.current.n;
}

// What the server says at `url`, read again whenever `again` moves (the snapshot, or its time): { url,
// body, at } once it answers, { url, error, code } when it refuses (its message, else `refused`, and its
// error code) or { url, error } when it does not answer, null before the first answer and while `url`
// is null. A read that fails after one answered keeps the answer, with `unanswered` why (`offline`, or
// `unreadable` from resources.js readTrusted) and `readAt` when it was read. One drawn for the url before, until this
// one's own answers (`keep`), is `pending`. The answer the window already holds
// (resources.js), the copy saved from an earlier window included, is drawn until the server's replaces
// it. `options` are useResource's.
export function useRead(get, url, again, refused = "desk can't read this.", options = {}) {
  const { data, isError, error, dataUpdatedAt, isPlaceholderData: pending } = useResource(get, url, again, options);
  const unanswered = pending ? null : isError ? (error?.code === 'unreadable' ? 'unreadable' : 'offline') : data?.kept ? data.why ?? 'offline' : null;
  const readAt = unanswered ? data?.readAt ?? dataUpdatedAt : null;
  return useMemo(() => {
    if (!url) return null;
    if (!data) return isError ? { url, error: "The server didn't answer." } : null;
    return data.ok ? { url, body: data.body, at: data.at, ...(unanswered ? { unanswered, readAt } : {}), ...(pending ? { pending } : {}) } : { url, error: data.error ?? refused, code: data.code ?? null };
  }, [url, data, isError, refused, unanswered, readAt, pending]);
}

// Why writes are off right now, or null when they are allowed (blockedIn's text).
export const Writes = createContext(null);
export const useWritesBlocked = () => useContext(Writes);
