import { useCallback, useEffect, useRef, useState } from 'react';
import { Prefs, useColorScheme, usePrefs } from './color-scheme.js';
import { Frame, inboxCount, WINDOW_DRAG } from './frame.jsx';
import { keep, kept, reloadApp, useKept } from './kept.js';
import { Palette, useRecent } from './palette.jsx';
import { linkTarget, ROUTES, screenAt } from './routes.js';
import { blockedIn, restartAsked, useConnection, Writes } from './connection.jsx';
import { AsOf } from './loading.jsx';
import { copyFrom, FirstRun, NotInstalled, retryText, SignedOut, Toast, Unreachable } from './system.jsx';
import { OFFLINE_SINCE } from './tray.jsx';
import { client, FRESH_MS, KEPT_HEADER, useSavedShown } from './resources.js';
import { HistoryScreen, useHistory } from './history.jsx';
import { usePreload } from './preload.js';
import { RestartDesk } from './restart.jsx';

// Desk.app's shell features, from the window: the Dock badge follows the sidebar's Inbox count on every change
// (the shell shows it only while Show dock badge is on); and the time the Mac went offline is kept for
// the popover's "As of". The popover's rows and buttons open a screen as a desk:// link does (Body).
function useShell(desk, count) {
  useEffect(() => { if (Number.isSafeInteger(count)) desk?.badge?.(count); }, [desk, count]);
  useEffect(() => {
    const down = () => keep('localStorage', OFFLINE_SINCE, String(Date.now()));
    const up = () => keep('localStorage', OFFLINE_SINCE, null);
    if (navigator.onLine === false) { if (!kept('localStorage', OFFLINE_SINCE)) down(); } else up();
    window.addEventListener('offline', down);
    window.addEventListener('online', up);
    return () => { window.removeEventListener('offline', down); window.removeEventListener('online', up); };
  }, []);
}

// Opens Terminal running /desk-setup in one of the repos /api/setup found.
const openFolder = (get) => (folder) => get('/api/terminal', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder }),
});

// The card a system state shows in place of the frame (the server-down card sits inside it: Body), or
// null once the frame shows.
function systemView(c, get) {
  if (c.view === 'unreachable') return <Unreachable snapshot={c.snapshot} attempt={c.attempt} left={c.left} onRetry={c.retry} />;
  if (c.view === 'signed-out') return <SignedOut checkout={c.checkout} />;
  if (c.view === 'not-installed') return <NotInstalled />;
  if (c.view === 'first-run') return <FirstRun found={c.setup?.found ?? []} open={openFolder(get)} />;
  return null;
}

// §2.5's app banners. `Later` hides App updated until Desk next comes to the front at least an hour on.
export const LATER_MS = 60 * 60 * 1000;
const FAILED_SEEN = 'desk:build-failed-dismissed';

function useAppBanners(c, get, reload) {
  const [later, setLater] = useState(null);
  const [failedSeen, setFailedSeen] = useState(() => kept('localStorage', FAILED_SEEN));
  useEffect(() => {
    if (later == null) return undefined;
    const back = () => { if (Date.now() - later >= LATER_MS) setLater(null); };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [later]);
  const updated = c.app?.updated && later == null;
  useEffect(() => {
    if (!updated) return undefined;
    const key = (e) => { if (e.metaKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'r') { e.preventDefault(); reload(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [updated, reload]);
  const out = [];
  if (updated) {
    out.push({ id: 'app-updated', tone: 'info', glyph: null, body: 'Desk updated. Reload to use the new version of the app.',
      actions: [{ label: 'Reload ⌘R', run: reload }, { label: 'Later', run: () => setLater(Date.now()) }] });
  }
  if (c.view === 'restarting') {
    const copy = copyFrom(c.snapshot);
    out.push({ id: 'restarting', tone: 'info', glyph: '◌', body: `${restartAsked() ? 'Desk is restarting.' : "Desk's server is restarting after an update."} Reconnecting…${copy && ` ${copy}`}`, action: null });
  }
  const failed = c.app?.failed;
  if (failed && failed !== failedSeen) {
    out.push({ id: 'app-failed', tone: 'warn', glyph: '!', body: "Desk updated, but the app's new version didn't build. You're on the previous app version.",
      sub: 'The update itself still applies: supervisors and workers run the new desk code. Only the window stays on the previous app.',
      actions: [
        { label: 'Open install log', run: () => { get('/api/settings/install-log', { method: 'POST' }).catch(() => {}); } },
        { label: 'Dismiss', run: () => { keep('localStorage', FAILED_SEEN, failed); setFailedSeen(failed); } },
      ] });
  }
  return out;
}

function Body({ c, get, routes, reload, desk, Events }) {
  // Kept across a reload for a new app, so the window comes back on the same screen (§2.5).
  const [lastPath, setLastPath] = useKept('path', '/');
  // Cmd-[ and Cmd-] go through `open` too, so a page not loaded stays shut while the server is down.
  const opener = useRef(null);
  const { entry, go, peek, restoreKey } = useHistory(lastPath, opener);
  const path = entry.path;
  useEffect(() => { setLastPath(path); }, [path]);
  useShell(desk, inboxCount(c.snapshot).n);
  const banners = useAppBanners(c, get, reload);
  // A desk:// link, a clicked notification, or the popover's row or button opens its screen (Desk.app's
  // preload: the one that opened Desk, then each later one). It is asked for once: the preload has no
  // way to stop listening.
  // It goes through `open`, as every other way to a screen does, so a screen never loaded stays shut.
  const linked = useRef(false);
  const known = useRef(routes);
  known.current = routes;
  useEffect(() => {
    if (linked.current) return;
    linked.current = true;
    desk?.onDeepLink?.((route) => { setJumped({}); opener.current(linkTarget(route, known.current)); });
  }, []);
  // A new object at each open from a link or the palette, which the sidebar shows even where the window
  // is already on that page (frame.jsx useFolds).
  const [jumped, setJumped] = useState(null);
  const [palette, setPalette] = useState(false);
  const recent = useRecent(path);
  const down = c.view === 'unreachable';
  // Each outage's end hands the screens a new `read`, so a page drawn from kept reads reads live again.
  const [outages, setOutages] = useState(0);
  useEffect(() => (down ? () => setOutages((n) => n + 1) : undefined), [down]);
  const read = useKeptReads(get, outages);
  useNotifiedPreload(desk, read, path, known, c.snapshot);
  const { browsing, open, reach, server } = useServerDown(c, down, routes, path, go, peek);
  opener.current = open;
  const asOf = useAsOf(c);
  const card = systemView(c, get);
  // The window has no native title bar, so a card keeps the top 40 px to drag it by.
  if (card && !down) return <>{card}<div aria-hidden="true" data-drag="" style={WINDOW_DRAG} className="fixed inset-x-0 top-0 h-10" /></>;
  const screen = screenAt(path, routes);
  const Screen = screen ? routes[screen.id] : null;
  // Whether to draw what sits under a part only the snapshot gives a size to. On a first load with none saved
  // it waits, however long the server takes, rather than be pushed down when the snapshot lands; a server that
  // answers without one, or is down, leaves nothing to wait for.
  const sized = c.snapshot != null || c.view === 'app' || down;
  return (
    <>
      <Frame snapshot={c.snapshot} live={c.view === 'app'} path={screen ? path : '/'} jumped={jumped} go={open} routes={routes} title={screen ? screen.title?.(path) ?? screen.label : null}
        banners={banners} search={() => setPalette(true)} reach={reach} server={server} asOf={asOf} sized={sized}>
        {down && !browsing ? card : Screen ? <HistoryScreen key={`${screen.id}:${restoreKey}`} entry={entry}><Screen path={path} go={open} snapshot={c.snapshot} sized={sized} retry={c.retry} get={read} routes={routes} Events={Events} /></HistoryScreen> : (
          <main className="flex h-full flex-col items-center justify-center gap-1">
            <h1 className="text-base font-semibold">Desk</h1>
            {/* The live snapshot's time: a copy kept past its window is the title bar's "◌ As of" (useAsOf). */}
            {c.snapshot?.at && <p className="m-0"><AsOf at={c.snapshot.at} stale={false} /></p>}
          </main>
        )}
      </Frame>
      <Palette open={palette} setOpen={setPalette} snapshot={c.snapshot} routes={routes} go={(to) => { setJumped({}); open(to); }} recent={recent} />
    </>
  );
}

// The screen the latest notification shown names (Desk.app's preload sends each route as it shows, checked
// as a click's is), preloaded until the window goes to any screen, that one included (preload.js). The
// server's Inbox list may predate the item, so it is preloaded again each time the server holds a new one.
function useNotifiedPreload(desk, get, path, known, snapshot) {
  const [notified, setNotified] = useState(null);
  const heard = useRef(false);
  useEffect(() => {
    if (heard.current) return;
    heard.current = true;
    desk?.onPreload?.((route) => setNotified(linkTarget(route, known.current)));
  }, []);
  useEffect(() => { setNotified(null); }, [path]);
  usePreload(get, notified ? [notified] : [], snapshot, snapshot?.inbox?.at);
}

// When the oldest saved copy on screen was read, the snapshot's included, once past its freshness window:
// the frame's "As of". Null once the server's answers have replaced them.
function useAsOf(c) {
  const now = Date.now();
  const reads = useSavedShown(client, now);
  const snap = c.saved != null && now - c.saved > FRESH_MS ? c.saved : null;
  return reads == null ? snap : snap == null ? reads : Math.min(reads, snap);
}

// §2.8: while the server is down the frame stays around the server-down card, and the window can still
// move between the screens it loaded while the server answered. Opening one swaps the card for that
// screen drawn from the copy kept (the snapshot, and its own reads: useKeptReads), with the card's
// state as a banner over it; a page never loaded has nothing kept, so it stays shut until the server is
// back. Pages are told apart by path, so one ticket's page opening says nothing of another's; a
// screen's own path (its sidebar item) opens the last of its pages the window loaded. Each outage
// starts on the card.
//   browsing  a kept screen shows in place of the card
//   open      go, refusing a page not loaded while the server is down
//   reach     whether the page at `path` can open, while down (null while the server answers)
//   server    the server-down banner over a kept screen, or null
function useServerDown(c, down, routes, path, go, peek) {
  const loaded = useRef(new Set());
  const last = useRef(new Map());
  const [browsing, setBrowsing] = useState(false);
  useEffect(() => { if (!down) setBrowsing(false); }, [down]);
  const shown = screenAt(path, routes);
  if (!down && c.view === 'app' && shown) { loaded.current.add(path); last.current.set(shown.path, path); }
  const reach = down ? (to) => loaded.current.has(to) || last.current.has(to) : null;
  // `to` may be a step through history (-1 back, 1 forward): that visit's own page must have loaded.
  const open = (to, options) => {
    if (!down) return go(to, options);
    if (typeof to === 'number') {
      const at = peek(to);
      if (at == null || (screenAt(at, routes) && !loaded.current.has(at))) return undefined;
      setBrowsing(true);
      return go(to, options);
    }
    if (screenAt(to, routes) && !reach(to)) return undefined;
    setBrowsing(true);
    return go(loaded.current.has(to) ? to : last.current.get(to) ?? to, options);
  };
  const copy = copyFrom(c.snapshot);
  const server = down && browsing ? {
    id: 'unreachable', tone: 'warn', glyph: '!', body: `Desk can't reach its local server.${copy && ` ${copy}`}`, sub: retryText(c.left, c.attempt),
    actions: [{ label: 'Try now', run: c.retry }, { label: 'Show the fix', run: () => setBrowsing(false) }],
  } : null;
  return { browsing, open, reach, server };
}

// The last answer to each read a screen made while the server answered, so a page opened again while it
// is down draws what it last read rather than a failed read. Only a read the server cannot be reached
// for falls back to it; any answer the server gives is passed through, as the service worker does.
function useKeptReads(get, outages) {
  const kept = useRef(new Map());
  return useCallback(async (url, opts) => {
    const isRead = !opts?.method || opts.method === 'GET';
    let r;
    try {
      r = await get(url, opts);
    } catch (e) {
      const copy = isRead ? kept.current.get(url) : null;
      // Marked as kept, so the store does not save it as a read made now (resources.js KEPT_HEADER).
      if (copy) return new Response(copy.body, { status: 200, headers: { 'Content-Type': copy.type, [KEPT_HEADER]: String(copy.at) } });
      throw e;
    }
    if (isRead && r.status === 200) kept.current.set(url, { body: await r.clone().text(), type: r.headers.get('Content-Type') ?? 'application/json', at: Date.now() });
    return r;
  }, [get, outages]);
}

// `deps` stands in for fetch, EventSource, Cache Storage and the countdown's second (useConnection),
// `routes` for the screens that exist (routes.js ROUTES), `desk` for Desk.app's bridge (window.desk)
// and `reload` for reloading the window.
export default function App({ deps = {} }) {
  const desk = deps.desk ?? globalThis.window?.desk;
  const prefs = usePrefs(desk);
  useColorScheme(document.documentElement, prefs.prefs);
  const c = useConnection(deps);
  // One function for the window's life: a screen reads again when the `get` it holds changes.
  const fallback = useCallback((u, o) => fetch(u, o), []);
  const get = deps.get ?? fallback;
  return (
    <Prefs.Provider value={prefs}>
      <Writes.Provider value={blockedIn(c.view)}>
        <RestartDesk get={get} desk={desk}>
          <Body c={c} get={get} routes={deps.routes ?? ROUTES} reload={deps.reload ?? reloadApp} desk={desk} Events={deps.Events ?? globalThis.EventSource} />
        </RestartDesk>
        <Toast text={c.toast} onDismiss={c.dismiss} />
      </Writes.Provider>
    </Prefs.Provider>
  );
}
