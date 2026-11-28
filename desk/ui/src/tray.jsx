// The glance (screen-spec §12): the 320 x 360 popover Desk.app opens from the menu-bar icon or ⌃⌥D, the
// app's own page at /?view=tray. It reads the snapshot and the needs-you list once each time it is shown
// (Desk.app loads it afresh), and answers "does anything need me, and is anything broken?": the count and
// the oldest, health, workers, usage, and the top 3 items, production broken first. A row, Answer next and
// Open Desk bring Desk's window to the front (window.desk.trayOpen); Start it starts the server's job.
import { useCallback, useEffect, useState } from 'react';
import { useColorScheme, usePrefs } from './color-scheme.js';
import { waited } from './frame.jsx';
import { Icon } from './icons.jsx';
import { kept } from './kept.js';
import { CACHE, SNAPSHOT } from './snapshot.js';
import { Button, clock } from './system.jsx';
import { plural } from './words.js';

export const TOP = 3;
// Kept across windows: when the Mac went offline, written by Desk's window as it hears it (App.jsx).
export const OFFLINE_SINCE = 'desk:offline-since';

// Where a row and Answer next open Desk's window: that item in the Inbox.
export const itemRoute = (item) => `/inbox/${encodeURIComponent(item.id)}`;
// A time as a weekday and a clock, Tue 08:00.
const dayTime = (ms) => `${new Date(ms).toLocaleDateString('en-GB', { weekday: 'short' })} ${clock(ms)}`;
const ageOf = (item) => (item.since ? item.since : item.waited_s != null ? new Date(Date.now() - item.waited_s * 1000).toISOString() : null);
const daysOf = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 86_400_000 : 0);

// The first TOP items as the Inbox orders them: production broken first, then needs-you's order.
export const topItems = (items = []) => [...items.filter((i) => i.production_broken), ...items.filter((i) => !i.production_broken)].slice(0, TOP);

// One read: { state, snapshot, inbox }, state ok | down | signed-out. `get` is the page's fetch and
// `store` Cache Storage, for the copy the window kept last while the server is down.
export async function readGlance({ get = (u) => fetch(u), store = globalThis.caches } = {}) {
  let r;
  try { r = await get(SNAPSHOT); } catch {
    let snapshot = null;
    try { snapshot = store ? await (await (await store.open(CACHE)).match(SNAPSHOT))?.json() ?? null : null; } catch { snapshot = null; }
    return { state: 'down', snapshot, inbox: null };
  }
  if (r.status === 401) return { state: 'signed-out', snapshot: null, inbox: null };
  if (r.status !== 200) return { state: 'down', snapshot: null, inbox: null };
  const snapshot = await r.json();
  let inbox = null;
  try { const i = await get('/api/inbox'); if (i.status === 200) inbox = await i.json(); } catch { inbox = null; }
  return { state: 'ok', snapshot, inbox };
}

function Health({ health }) {
  if (!health) return null;
  const n = health.failing?.length ?? 0;
  return n
    ? <span data-health="" className="ml-auto inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full bg-fail-bg px-2 text-xs font-medium text-fail ring-1 ring-inset ring-fail-bd"><span aria-hidden="true">✕</span>{plural(n, 'check')} failing</span>
    : <span data-health="" className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-done"><span aria-hidden="true" className="size-[7px] rounded-full bg-done" />Healthy</span>;
}

// "● 7 workers · cap 30 · 27.5 GiB free"
export function workersLine(m) {
  if (!m) return null;
  return [plural(m.running ?? 0, 'worker'), m.cap != null ? `cap ${m.cap}` : null, m.avail_gib != null ? `${Number(m.avail_gib).toFixed(1)} GiB free` : null].filter(Boolean).join(' · ');
}

// A usage window's use now, in percent: one whose reset has passed reads 0 (usage-pace.mjs windowUse).
const use = (w, now) => (!w ? null : w.resetsAt * 1000 <= now ? 0 : Math.round(w.utilization * 100));
function Meter({ label, pct, title }) {
  const tone = pct >= 100 ? 'text-fail' : pct >= 80 ? 'text-needs' : 'text-foreground';
  const fill = pct >= 100 ? 'bg-fail' : pct >= 80 ? 'bg-needs-solid' : 'bg-foreground';
  return (
    <div className="grid grid-cols-[62px_1fr_34px] items-center gap-2 text-[12.5px] text-muted-fg" title={title}>
      <span className="truncate">{label}</span>
      <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted"><span className={`block h-full rounded-full ${fill}`} style={{ width: `${Math.min(100, pct)}%` }} /></span>
      <b className={`text-right font-semibold tabular-nums ${tone}`}>{pct}%</b>
    </div>
  );
}
function Usage({ usage, now }) {
  const r = usage?.reading;
  if (!r?.at) return null;
  const five = r.none?.includes('five_hour') ? null : use(r.five_hour, now);
  const seven = r.none?.includes('seven_day') ? null : use(r.seven_day, now);
  const reset = r.seven_day?.resetsAt ? r.seven_day.resetsAt * 1000 : null;
  return (
    <div data-usage="" className="flex flex-col gap-1.5">
      {five != null && <Meter label="Claude 5h" pct={five} title={`Claude 5h ${five}%`} />}
      {seven != null && <Meter label={reset ? `7d ${dayTime(reset).split(' ')[0]}` : '7d'} pct={seven} title={`7d ${seven}%${reset ? `, resets ${dayTime(reset)}` : ''}`} />}
    </div>
  );
}

function Row({ item, open }) {
  const at = ageOf(item);
  const broken = item.production_broken;
  return (
    <li>
      <button type="button" onClick={() => open(itemRoute(item))} data-item={item.id} title={item.question}
        className={`-mx-1.5 flex h-[34px] w-[calc(100%+12px)] items-center gap-2 rounded-md px-1.5 text-left text-[13px] hover:bg-muted focus-visible:shadow-[inset_0_0_0_2px_var(--focus)] focus-visible:outline-none ${broken ? 'text-fail' : ''}`}>
        <span className="w-[58px] shrink-0 truncate font-mono font-medium">{broken && <span aria-label="Production is broken">! </span>}{item.ticket ?? item.key}</span>
        <span className={`min-w-0 flex-1 truncate ${broken ? 'font-medium' : ''}`}>{item.question}</span>
        {at && <span data-waited="" className={`shrink-0 font-mono text-xs tabular-nums ${broken || daysOf(at) >= 7 ? 'text-fail' : 'text-muted-fg'}`}>{waited(at)}</span>}
        <span aria-hidden="true" className="text-muted-fg"><Icon name="chevron-right" size={14} /></span>
      </button>
    </li>
  );
}

// `desk` is Desk.app's bridge (window.desk), `get` the page's fetch, `store` Cache Storage and `online`
// whether the Mac is online; the tests pass stubs.
export function Tray({ desk = globalThis.window?.desk, get, store, online = () => navigator.onLine !== false, now = () => Date.now() }) {
  const [g, setG] = useState(null);
  const [starting, setStarting] = useState(false);
  const load = useCallback(async () => setG(await readGlance({ get, store })), [get, store]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') desk?.trayClose?.(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [desk]);

  const open = (route = null) => desk?.trayOpen?.(route);
  const start = async () => {
    setStarting(true);
    try { await desk?.trayStart?.(); } catch { /* the job did not start: the read below says so */ }
    await load();
    setStarting(false);
  };

  const t = now();
  const s = g?.snapshot;
  const n = s?.needs_you?.count ?? 0;
  const offline = g?.state === 'ok' && !online();
  const items = topItems(g?.inbox?.items);
  let head, body = null, actions;
  if (!g) {
    head = <span className="text-[13px] text-muted-fg">Reading Desk…</span>;
    actions = null;
  } else if (g.state === 'down') {
    head = <><span className="text-fail"><Icon name="server-off" size={16} /></span>Desk's server isn't running.</>;
    body = <p className="py-2.5 text-[13px] text-muted-fg">Workers and the supervisor keep running.{s?.at ? ` The window shows the copy from ${clock(s.at)}.` : ''}</p>;
    actions = <Button variant="primary" onClick={start} disabled={starting}>{starting ? 'Starting…' : 'Start it'}</Button>;
  } else if (g.state === 'signed-out') {
    head = <>Desk isn't signed in</>;
    body = <p className="py-2.5 text-[13px] text-muted-fg">Open Desk to see why.</p>;
    actions = <Button variant="outline" onClick={() => open()}>Open Desk</Button>;
  } else if (n === 0) {
    const pass = g.inbox?.next_pass_at ? `Next pass ${clock(g.inbox.next_pass_at)}. ` : '';
    const running = s?.machine?.running ?? 0;
    head = <><span aria-hidden="true" className="text-done">✓</span>Nothing needs you<Health health={s?.health} /></>;
    body = <p data-quiet="" className="py-3.5 text-[13px] text-muted-fg">{pass}{running ? `${plural(running, 'worker')} ${running === 1 ? 'is' : 'are'} running.` : 'No workers are running.'}</p>;
    actions = <Button variant="outline" onClick={() => open()}>Open Desk</Button>;
  } else {
    const since = Number(kept('localStorage', OFFLINE_SINCE)) || null;
    head = (
      <>
        <span aria-hidden="true" className="text-needs">◆</span>{n} need{n === 1 ? 's' : ''} you
        {!offline && s?.needs_you?.oldest_at && <span className="text-[12.5px] font-normal text-muted-fg">· oldest {waited(s.needs_you.oldest_at, t)}</span>}
        {offline ? <span data-stamp="" className="ml-auto shrink-0 font-mono text-xs font-normal text-muted-fg">◌ As of {clock(since ?? s?.at ?? t)}</span> : <Health health={s?.health} />}
      </>
    );
    body = items.length
      ? <ul aria-label="Needs you" className="flex flex-col">{items.map((i) => <Row key={i.id} item={i} open={open} />)}</ul>
      : <p className="py-2.5 text-[13px] text-muted-fg">Open the Inbox to see them.</p>;
    actions = <>
      <Button variant="outline" onClick={() => open()}>Open Desk</Button>
      <Button variant="primary" className="ml-auto" onClick={() => open(items[0] ? itemRoute(items[0]) : '/inbox')}>Answer next</Button>
    </>;
  }
  const figures = g?.state === 'ok';
  return (
    <main aria-label="Desk" className="flex h-screen flex-col gap-2 overflow-hidden bg-popover px-4 py-3.5 text-foreground">
      <h1 data-head="" className="flex min-h-[22px] items-center gap-1.5 text-[15px] font-semibold">{head}</h1>
      {figures && s?.machine && <p data-workers="" className="flex items-center gap-1.5 text-[12.5px] text-muted-fg tabular-nums"><span aria-hidden="true" className="size-[7px] rounded-full bg-run" />{workersLine(s.machine)}</p>}
      {figures && <Usage usage={s?.usage} now={t} />}
      {g && <div className="h-px shrink-0 bg-border" />}
      <div className="min-h-0 flex-1">{body}</div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </main>
  );
}

// The popover page: the window's theme and density, then the glance.
export function TrayApp() {
  const { prefs } = usePrefs(globalThis.window?.desk);
  useColorScheme(document.documentElement, prefs);
  return <Tray />;
}
