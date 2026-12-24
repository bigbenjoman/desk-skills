// The glance (screen-spec §12): the 320 x 360 popover Desk.app opens from the menu-bar icon or ⌃⌥D, the
// app's own page at /?view=tray. Desk.app keeps the page loaded between openings: its first frame is the
// snapshot and needs-you list the window or the popover saved last (resources.js), and it reads both again
// as it loads and each time it is shown. It answers "does anything need me, and is anything broken?": the count and
// the oldest, health, workers, usage, and the top 3 items, production broken first. A row, Answer next and
// Open Desk bring Desk's window to the front (window.desk.trayOpen); Start it starts the server's job.
import { useCallback, useEffect, useState } from 'react';
import { AsOf, Hold } from './loading.jsx';
import { useColorScheme, usePrefs } from './color-scheme.js';
import { failingCount, machineLine, waited } from './frame.jsx';
import { Icon } from './icons.jsx';
import { ageTone, brokenFirst, hoursOf, waitedText } from './inbox.jsx';
import { kept } from './kept.js';
import { FRESH_MS, INBOX_KEY, remember, savedAt, savedBody, SNAPSHOT_KEY } from './resources.js';
import { itemPath } from './routes.js';
import { Button, clock, dayTime } from './system.jsx';
import { resetOf } from './usage-figures.js';
import { plural } from './words.js';

export const TOP = 3;
// Kept across windows: when the Mac went offline, written by Desk's window as it hears it (App.jsx).
export const OFFLINE_SINCE = 'desk:offline-since';

// Where a row and Answer next open Desk's window: that item in the Inbox.
export const itemRoute = (item) => itemPath(item.id);

// The first TOP items as the Inbox orders them.
export const topItems = (items = []) => brokenFirst(items).slice(0, TOP);

// One read: { state, snapshot, inbox }, state ok | down | signed-out | error. `get` is the page's fetch.
// While the server is down the snapshot is the one held, the copy saved last until a read replaced it. A
// server that answers but cannot give its snapshot is `error`: running, so Start it would do nothing.
export async function readGlance({ get = (u) => fetch(u) } = {}) {
  let r;
  try { r = await get(SNAPSHOT_KEY); } catch {
    return { state: 'down', snapshot: savedBody(SNAPSHOT_KEY), inbox: null };
  }
  if (r.status === 401) return { state: 'signed-out', snapshot: null, inbox: null };
  let snapshot = null;
  try { if (r.status === 200) snapshot = await r.json(); } catch { snapshot = null; }
  if (!snapshot) return { state: 'error', snapshot: null, inbox: null };
  remember(SNAPSHOT_KEY, snapshot);
  let inbox = null;
  try { const i = await get(INBOX_KEY); if (i.status === 200) inbox = await i.json(); } catch { inbox = null; }
  if (inbox) remember(INBOX_KEY, inbox);
  return { state: 'ok', snapshot, inbox };
}

// The glance from what was saved last, with `saved` the time it was read; null with no snapshot saved.
function savedGlance() {
  const snapshot = savedBody(SNAPSHOT_KEY);
  return snapshot ? { state: 'ok', snapshot, inbox: savedBody(INBOX_KEY), saved: savedAt(SNAPSHOT_KEY) } : null;
}

function Health({ health }) {
  if (!health) return null;
  const n = failingCount(health);
  return n
    ? <span data-health="" className="ml-auto inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full bg-fail-bg px-2 text-xs font-medium text-fail ring-1 ring-inset ring-fail-bd"><span aria-hidden="true">✕</span>{plural(n, 'check')} failing</span>
    : <span data-health="" className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-done"><span aria-hidden="true" className="size-[7px] rounded-full bg-done" />Healthy</span>;
}

// `wide` leaves the label room for a date ("Month 12 Jan").
function Meter({ label, pct, title, wide = false }) {
  const tone = pct >= 100 ? 'text-fail' : pct >= 80 ? 'text-needs' : 'text-foreground';
  const fill = pct >= 100 ? 'bg-fail' : pct >= 80 ? 'bg-needs-solid' : 'bg-foreground';
  return (
    <div className={`grid ${wide ? 'grid-cols-[84px_1fr_34px]' : 'grid-cols-[62px_1fr_34px]'} items-center gap-2 text-[12.5px] leading-4 text-muted-fg`} title={title}>
      <span className="truncate">{label}</span>
      <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted"><span className={`block h-full rounded-full ${fill}`} style={{ width: `${Math.min(100, pct)}%` }} /></span>
      <b className={`text-right font-semibold tabular-nums ${tone}`}>{pct}%</b>
    </div>
  );
}
const WINDOW = { five_hour: '5h', seven_day: '7d', monthly: 'Month' };
// A window's reset in its label's room: a 5-hour window's time, whichever day it falls on; a longer one's
// time today, weekday within the week, else its date. The title has it in full.
function resetLabel(k, at, now) {
  if (k === 'five_hour') return clock(at);
  const r = resetOf(at, now);
  return /^[A-Z]/.test(r) ? r.split(' ')[0] : r;
}
// Each window's use as the server worked it out (desk-q's home view, usage.pct).
function Usage({ usage, now }) {
  const wide = !!usage?.defaults?.some((s) => s.windows.monthly);
  if (usage?.defaults?.length) return (
    <div data-usage="" className="flex shrink-0 flex-col gap-1.5">
      {usage.defaults.map((s) => <section key={`${s.provider}-${s.n}`} className="flex flex-col gap-0.5">
        <div className="flex items-center gap-1 text-xs" title={`${s.role} · ${s.provider} · ${s.account}${s.also_reviewer ? ' · also reviewer' : ''}`}>
          <b className="shrink-0">{s.also_reviewer ? 'Coder & reviewer' : s.role}</b><span className="shrink-0 text-muted-fg">{s.provider}</span><span className="truncate text-muted-fg">{s.account}</span>
        </div>
        {Object.entries(s.windows).filter(([, w]) => w).map(([k, w]) => <Meter key={k} wide={wide}
          label={`${WINDOW[k]}${w.resets_at ? ` ${resetLabel(k, w.resets_at, now)}` : ''}`}
          pct={w.pct} title={`${s.account} ${WINDOW[k]} ${w.pct}%${w.resets_at ? `, resets ${resetOf(w.resets_at, now)}` : ''}`} />)}
        {!Object.values(s.windows).some(Boolean) && <span className="text-xs text-muted-fg">No reading yet</span>}
      </section>)}
    </div>
  );
  const pct = usage?.pct;
  if (!pct) return null;
  const five = pct.five_hour, seven = pct.seven_day;
  const reset = usage.reading?.seven_day?.resetsAt ? usage.reading.seven_day.resetsAt * 1000 : null;
  return (
    <div data-usage="" className="flex flex-col gap-1.5">
      {five != null && <Meter label="Claude 5h" pct={five} title={`Claude 5h ${five}%`} />}
      {seven != null && <Meter label={reset ? `7d ${dayTime(reset).split(' ')[0]}` : '7d'} pct={seven} title={`7d ${seven}%${reset ? `, resets ${dayTime(reset)}` : ''}`} />}
    </div>
  );
}

function Row({ item, open }) {
  const at = waitedText(item);
  const broken = item.production_broken;
  return (
    <li>
      <button type="button" onClick={() => open(itemRoute(item))} data-item={item.id} title={item.question}
        className={`-mx-1.5 flex h-[34px] w-[calc(100%+12px)] items-center gap-2 rounded-md px-1.5 text-left text-[13px] hover:bg-muted focus-visible:shadow-[inset_0_0_0_2px_var(--focus)] focus-visible:outline-none ${broken ? 'text-fail' : ''}`}>
        <span className="w-[58px] shrink-0 truncate font-mono font-medium">{broken && <span aria-label="Production is broken">! </span>}{item.ticket ?? item.key}</span>
        <span className={`min-w-0 flex-1 truncate ${broken ? 'font-medium' : ''}`}>{item.question}</span>
        {at && <span data-waited="" className={`shrink-0 font-mono text-xs tabular-nums ${broken ? 'text-fail' : ageTone(hoursOf(item))}`}>{at}</span>}
        <span aria-hidden="true" className="text-muted-fg"><Icon name="chevron-right" size={14} /></span>
      </button>
    </li>
  );
}

// `desk` is Desk.app's bridge (window.desk), `get` the page's fetch and `online` whether the Mac is
// online; the tests pass stubs.
export function Tray({ desk = globalThis.window?.desk, get, online = () => navigator.onLine !== false, now = () => Date.now() }) {
  const [g, setG] = useState(savedGlance);
  const [starting, setStarting] = useState(false);
  const load = useCallback(async () => setG(await readGlance({ get })), [get]);
  useEffect(() => { load(); }, [load]);
  // Shown again, the popover reads again; what it shows stays until the read answers.
  useEffect(() => {
    const again = () => { if (document.visibilityState !== 'hidden') load(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again); };
  }, [load]);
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
  // The count the rows come from: the Inbox's own, which also lists what desk-q's count leaves out (a red
  // main, needs-you.mjs `collect`), so the glance never reads Nothing needs you over an item. The snapshot's
  // count stands in only where the Inbox could not be read.
  const n = Number.isInteger(g?.inbox?.count) ? g.inbox.count : (s?.needs_you?.count ?? null);
  const offline = g?.state === 'ok' && !online();
  const items = topItems(g?.inbox?.items);
  // Offline, the figures are the copy from when the Mac went offline; drawn from the copy saved last, they
  // are as of its read once that is past its freshness window: the stamp says when.
  const savedOld = g?.saved != null && t - g.saved > FRESH_MS;
  const stamp = offline || savedOld
    ? <span data-stamp="" className="ml-auto shrink-0"><AsOf at={offline ? Number(kept('localStorage', OFFLINE_SINCE)) || s?.at || t : g.saved} /></span>
    : <Health health={s?.health} />;
  let head, body = null, actions;
  if (!g) {
    head = <><span>Desk</span><Hold className="h-4 w-16" /></>;
    actions = null;
  } else if (g.state === 'down') {
    head = <><span className="text-fail"><Icon name="server-off" size={16} /></span>Desk's server isn't running.</>;
    body = <p className="py-2.5 text-[13px] text-muted-fg">Workers and the supervisor keep running.{s?.at ? ` The window shows the copy from ${clock(s.at)}.` : ''}</p>;
    actions = <Button variant="primary" onClick={start} disabled={starting}>{starting ? 'Starting…' : 'Start it'}</Button>;
  } else if (g.state === 'signed-out' || g.state === 'error' || n == null || (!g.inbox && n === 0)) {
    // An unread Inbox with the snapshot's 0 is not an all-clear: that count leaves out what only the
    // Inbox lists, so it reads as the state it is, unknown.
    head = g.state === 'signed-out' ? <>Desk isn't signed in</> : <>Desk can't read its state</>;
    body = <p className="py-2.5 text-[13px] text-muted-fg">Open Desk to see why.</p>;
    actions = <Button variant="outline" onClick={() => open()}>Open Desk</Button>;
  } else if (n === 0) {
    const pass = g.inbox?.next_pass_at ? `Next pass ${clock(g.inbox.next_pass_at)}. ` : '';
    const running = s?.machine?.running ?? 0;
    head = <><span aria-hidden="true" className="text-done">✓</span>Nothing needs you{stamp}</>;
    body = <p data-quiet="" className="py-3.5 text-[13px] text-muted-fg">{pass}{running ? `${plural(running, 'worker')} ${running === 1 ? 'is' : 'are'} running.` : 'No workers are running.'}</p>;
    actions = <Button variant="outline" onClick={() => open()}>Open Desk</Button>;
  } else {
    head = (
      <>
        <span aria-hidden="true" className="text-needs">◆</span>{n} need{n === 1 ? 's' : ''} you
        {!offline && s?.needs_you?.oldest_at && <span className="text-[12.5px] font-normal text-muted-fg">· oldest {waited(s.needs_you.oldest_at, t)}</span>}
        {stamp}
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
    <main aria-label="Desk" className="flex h-screen flex-col gap-1.5 overflow-hidden bg-popover px-4 py-3 text-foreground">
      <h1 data-head="" className="flex min-h-[22px] items-center gap-1.5 text-[15px] font-semibold">{head}</h1>
      {figures && s?.machine && <p data-workers="" className="flex items-center gap-1.5 text-[12.5px] text-muted-fg tabular-nums"><span aria-hidden="true" className="size-[7px] rounded-full bg-run" />{machineLine(s.machine, { dot: false, room: false })}</p>}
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
