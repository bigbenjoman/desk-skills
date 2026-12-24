// The frame every Desk screen sits in (screen-spec §2.1-2.5): the 40 px title bar, the sidebar (232 px,
// or the 56 px rail in Compact), the banner slot and the 28 px status bar, all read from the live snapshot.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AsOf, Field } from './loading.jsx';
import { activeVendor, chainOf, fallbackBanner, holdOf } from './fallback-order.jsx';
import { Icon } from './icons.jsx';
import dispatch from './dispatch.svg';
import { focusMatch } from './history.jsx';
import { keep, kept } from './kept.js';
import { inboxItemPath, SCREENS, shownScreens, ticketAt, ticketPath } from './routes.js';
import { dayTime } from './system.jsx';
import { defaultSub, paceOf, step, useNow, usageBadge, windowWord } from './usage-figures.js';
import { listed, plural, runningSplit } from './words.js';

export const SERVER = '127.0.0.1:4823';
// Below this width the window is Compact: Standard's sidebar, list and detail pane need 1192 px.
export const COMPACT_BELOW = 1200;
const NAME_MAX = 20;
const OFFLINE = "You're offline. Queues and logs still update; PR and Jira panels show their last copy.";

// The window has no native title bar (hidden-inset): a region with this style is where it is dragged from.
export const WINDOW_DRAG = { WebkitAppRegion: 'drag' };
const noDrag = { WebkitAppRegion: 'no-drag' };

export function useWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  return online;
}

// How long ago `iso` was, as desk-q says it: 12d 14h, 5h 3m, 12m.
export function waited(iso, now = Date.now()) {
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (m >= 1440) return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${m}m`;
}

// A repo's name as the sidebar draws it: at most NAME_MAX characters, the rest an ellipsis.
export const shortName = (name) => (name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name);
// A batch's name as its row under its repo draws it: without a leading `<repo>:`, which the repo's own row already says.
const underName = (name, repo) => (name.startsWith(`${repo}:`) && name.length > repo.length + 1 ? name.slice(repo.length + 1) : name);
// A repo's GitHub name from its desk slug: owner__repo is owner/repo.
export const fullName = (slug) => slug.replace('__', '/');
// Whether a key press is typing into a field, which a single-key shortcut leaves alone.
export const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName ?? '') || !!e.target?.isContentEditable;

export function Kbd({ children }) {
  return <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-border bg-subtle px-1 font-mono text-[11px] font-medium text-muted-fg">{children}</kbd>;
}

// The link rule (§1.6): ⌘-click, or the ↗ that follows the key on hover and focus, opens the ticket's
// Jira page in the Mac's browser and leaves the window where it was. `browse` is the repo's
// `jira_browse` from the server. A plain click runs `open`, which opens the ticket's page where there
// is one, and does nothing without it; with neither the key is plain text.
export function TicketLink({ ticket, browse, open = null }) {
  return <ExternalLink text={ticket} url={browse ? `${browse}${ticket}` : null} where="Jira" open={open} />;
}

// The same rule for any key, PR number or SHA: `url` is where it opens, `where` names the site in its
// tooltip, and `open` is what a plain click does (none: nothing). With no url and no open it is plain text.
export function ExternalLink({ text, url, where, open = null }) {
  if (!url && !open) return <span className="font-mono text-[.93em] font-medium">{text}</span>;
  const click = (e) => {
    e.preventDefault();
    if (url && (e.metaKey || e.target.closest?.('[data-ext]'))) window.desk?.openExternal?.(url);
    else open?.();
  };
  return (
    <a href={url ?? '#'} onClick={click} title={[open && `Open ${text}`, url && `⌘-click to open ${text} in ${where}`].filter(Boolean).join(' · ')} style={noDrag}
      className="group inline-flex items-center gap-0.5 rounded-sm font-mono text-[.93em] font-medium text-foreground no-underline hover:underline hover:decoration-ring hover:underline-offset-3">
      {text}
      {url && <span data-ext="" className="hidden group-hover:inline-block group-focus-visible:inline-block"><Icon name="arrow-up-right" size={12} /></span>}
    </a>
  );
}

// The pace banner's dismissal, kept across reloads: the 5% step it was dismissed at, for the window
// that resets at `resets_at`. It shows again once the window passes the next step, or a new window starts.
const PACE_KEY = 'desk.usage-pace-dismissed';
const readDismissed = () => { try { return JSON.parse(window.localStorage.getItem(PACE_KEY) ?? 'null'); } catch { return null; } };
const writeDismissed = (v) => { try { window.localStorage.setItem(PACE_KEY, JSON.stringify(v)); } catch { /* private mode: for this load only */ } };

// The usage banners (screen-spec §2.5): while Claude is full with the fallback order on, the blue
// banner of where new coding work went, or the amber one while every subscription in the order is full
// too (fallback-order.jsx); one per other subscription at its limit with repos waiting for it,
// which cannot be dismissed; then the Claude default's 7-day window from 85%, until dismissed.
function usageBanners({ subs, chain, routes, go, now, dismissed, dismiss }) {
  const out = [];
  const usage = (to) => (routes.usage ? () => go(to) : null);
  const run = usage('/usage/subscriptions');
  const action = run ? { label: 'See subscriptions', run } : null;
  // While the order moved work or holds it, the repos following the Claude default wait in the fallback
  // banner; a repo pinned to a subscription keeps its own limit banner.
  const claudeDef = defaultSub(subs);
  const follows = new Set((subs?.repos ?? []).filter((r) => r.source === 'default').map((r) => r.name));
  const chained = !!(activeVendor(chain) || holdOf(chain));
  const chainWaits = (w) => chained && claudeDef && w.name === claudeDef.name;
  const waiting = (subs?.waiting ?? []).map((w) => (chainWaits(w) ? { ...w, repos: w.repos.filter((r) => !follows.has(r.name)) } : w)).filter((w) => w.repos.length);
  const fb = fallbackBanner({ chain, waiting: (subs?.waiting ?? []).filter(chainWaits).map((w) => ({ ...w, repos: w.repos.filter((r) => follows.has(r.name)) })), now, action });
  if (fb) out.push(fb);
  for (const w of waiting) {
    const names = w.repos.map((r) => r.name);
    const one = names.length === 1;
    const until = w.at != null ? `until ${dayTime(w.at)}` : 'until its limit lifts';
    out.push({
      id: `limit ${w.name}`, tone: 'warn', glyph: <Icon name="gauge" />,
      body: `${w.email} has reached its ${windowWord(w.type) ? `${windowWord(w.type)} ` : 'usage '}limit. ${listed(names)} wait${one ? 's' : ''} ${until}.${chain?.on ? '' : ` desk doesn't move ${one ? 'it' : 'them'} to another subscription.`}`,
      action,
    });
  }
  const def = defaultSub(subs);
  const week = def?.reading?.seven_day;
  if (week && week.pct >= 85 && !def.limit && week.resets_at > now) {
    const off = dismissed && dismissed.resets_at === week.resets_at && step(week.pct) <= dismissed.step;
    if (!off) {
      const pace = paceOf(week, now);
      const run = usage('/usage');
      out.push({
        id: 'usage pace', tone: 'warn', glyph: <Icon name="gauge" />,
        body: `Claude's 7-day window is at ${week.pct}% and resets ${dayTime(week.resets_at)}.${pace ? ` At this pace it fills ${dayTime(pace.at)}.` : ''}`,
        action: run ? { label: 'See usage', run } : null,
        dismiss: () => dismiss({ step: step(week.pct), resets_at: week.resets_at }),
      });
    }
  }
  return out;
}

// The banners due now, highest first in §2.5's priority order. Each is { id, tone, glyph, body, sub?,
// action, dismiss? } or with several buttons { ..., actions: [action] }. A production-broken park, a
// subscription at its limit and being offline cannot be dismissed; the pace banner can, until the
// window's next 5%. `system` holds the app's own (updated, restarting, build failed: App.jsx
// appBanners), which sit after the usage banners and before offline. `server` is the server-down
// banner a page shows while the server is down (App.jsx), second only to production broken.
export function bannersFor({ snapshot, online, routes, go, now = Date.now(), dismissed = null, dismiss = () => {}, system = [], server = null }) {
  const out = [];
  for (const r of snapshot?.repos ?? []) {
    for (const key of r.production_broken ?? []) {
      out.push({
        id: `broken ${r.slug} ${key}`, tone: 'crit', glyph: '!',
        body: <>Production is broken in {r.name}: <TicketLink ticket={key} browse={r.jira_browse} open={routes.ticket ? () => go(ticketPath(r.name, key)) : null} /> is waiting for your answer.</>,
        action: routes.inbox ? { label: 'Answer now', run: () => go(inboxItemPath(r.slug, key)) } : null,
      });
    }
  }
  if (server) out.push(server);
  out.push(...usageBanners({ subs: snapshot?.subscriptions, chain: chainOf(snapshot), routes, go, now, dismissed, dismiss }));
  out.push(...system);
  if (!online) out.push({ id: 'offline', tone: 'info', glyph: null, body: OFFLINE, action: null });
  return out;
}

const TONE = { crit: 'bg-fail-bg border-b-fail-bd', warn: 'bg-needs-bg border-b-needs-bd', run: 'bg-run-bg border-b-run-bd', info: 'bg-subtle border-b-border' };
const GLYPH = { crit: 'text-fail', warn: 'text-needs', run: 'text-run', info: 'text-muted-fg' };

function Banner({ b, more = null }) {
  const actions = b.actions ?? (b.action ? [b.action] : []);
  return (
    <div role={b.tone === 'crit' ? 'alert' : 'status'} data-banner={b.id}
      className={`flex shrink-0 items-center gap-2.5 border-b pr-3 pl-5 text-[13px] text-foreground ${b.sub ? 'min-h-10 py-1.5' : 'h-10'} ${TONE[b.tone]}`}>
      {b.glyph && <span className={`font-semibold ${GLYPH[b.tone]}`}>{b.glyph}</span>}
      {b.sub
        ? <span className="flex min-w-0 flex-col"><span className="truncate">{b.body}</span><span className="truncate text-[12.5px] text-muted-fg">{b.sub}</span></span>
        : <span className="min-w-0 truncate">{b.body}</span>}
      {/* Never squeezed, so a longer body is cut and the buttons stay where they are. */}
      <span className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">
        {actions.map((a, i) => (
          <button key={a.label} type="button" onClick={a.run}
            className={`inline-flex h-7 items-center rounded-md px-2.5 text-[12.5px] font-medium ${i === 0 ? 'border border-border bg-background' : 'text-muted-fg hover:bg-muted'}`}>{a.label}</button>
        ))}
        {b.dismiss && (
          <button type="button" onClick={b.dismiss} aria-label="Dismiss" title="Dismiss"
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-fg hover:bg-muted"><Icon name="x" size={14} /></button>
        )}
        {more}
      </span>
    </div>
  );
}

// At most two banners show; the rest wait behind "+n more", which lists them.
export function Banners({ list }) {
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  const rest = list.length - 2;
  const more = rest > 0 && (
    <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)}
      className="inline-flex h-7 items-center rounded-md px-2 text-[12.5px] font-medium text-muted-fg hover:bg-muted">
      {open ? 'Show fewer' : `+${rest} more`}
    </button>
  );
  const shown = open ? list : list.slice(0, 2);
  return <div className="flex shrink-0 flex-col">{shown.map((b, i) => <Banner key={b.id} b={b} more={i === 1 ? more : null} />)}</div>;
}

const countText = (n) => (n > 99 ? '99+' : String(n));

// The Inbox's count: the list the server holds (`inbox`: what the Inbox shows) once it holds one, else
// the snapshot's needs-you count, or null while neither has been read (pending, never a false 0).
// `current` is false while the snapshot's count has moved from the one the list was read at, until the
// list is read again.
export function inboxCount(snapshot) {
  const held = snapshot?.inbox, n = snapshot?.needs_you?.count;
  if (!held || !Number.isSafeInteger(held.count)) return { n: n ?? null, current: true };
  return { n: held.count, current: held.needs_you == null || n == null || n === held.needs_you };
}

function Pill({ needs, count, broken, onClick }) {
  const { n, current } = count;
  const tip = n == null ? 'Needs-you count pending'
    : `${n ? `${n} need${n === 1 ? 's' : ''} you${needs?.oldest_at ? ` · oldest ${waited(needs.oldest_at)}` : ''}` : 'Nothing needs you'}${current ? '' : ' · being read again'}`;
  const cls = `relative inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-xs font-semibold tabular-nums ${broken ? 'bg-fail-bg text-fail ring-1 ring-inset ring-fail-bd'
    : n ? 'bg-needs-bg text-needs ring-1 ring-inset ring-needs-bd' : 'font-medium text-muted-fg'}`;
  // The ◌ hangs beside the pill, so its coming and going leaves the pill where it is.
  const body = <><span aria-hidden="true">◆</span><span key={n} data-count="needs"><Field value={n} pending={n == null} width="3ch" /></span>{!current && <span aria-hidden="true" data-not-current="" className="absolute right-full mr-px">◌</span>}</>;
  return onClick
    ? <button type="button" onClick={onClick} title={tip} aria-label={tip} style={noDrag} className={cls}>{body}</button>
    : <span title={tip} aria-label={tip} className={cls}>{body}</span>;
}

// "● 7 workers · cap 30 · room for 7 more · 27.5 GiB free"; the menu-bar popover's, with its own dot,
// "7 workers · cap 30 · 27.5 GiB free" (`dot` and `room` false). With workers paused at a usage limit,
// "● 3 running · 24 paused · cap 30 · …".
export function machineLine(m, { dot = true, room = true } = {}) {
  if (!m) return null;
  return [`${dot ? '● ' : ''}${runningSplit(m.running ?? 0, m.paused ?? 0, plural(m.running ?? 0, 'worker'))}`, m.cap != null ? `cap ${m.cap}` : null,
    room && m.room != null ? `room for ${m.room} more` : null, m.avail_gib != null ? `${Number(m.avail_gib).toFixed(1)} GiB free` : null]
    .filter(Boolean).join(' · ');
}

export const SEARCH = 'Search tickets, PRs, commands';

// The title bar's way into the command palette: 360 px with its placeholder, or the icon alone in Compact.
function Search({ compact, open }) {
  const cls = 'flex h-7 items-center rounded-md border border-border bg-background text-[13px] text-muted-fg shadow-sm hover:bg-subtle';
  if (compact) {
    return <button type="button" onClick={open} aria-label={SEARCH} title={`${SEARCH} ⌘K`} style={noDrag} className={`${cls} w-7 justify-center`}><Icon name="search" size={14} /></button>;
  }
  return (
    <button type="button" onClick={open} aria-label={SEARCH} style={noDrag} className={`${cls} w-90 gap-2 pr-1 pl-2.5`}>
      <Icon name="search" size={14} /><span className="flex-1 text-left whitespace-nowrap">{SEARCH}</span><Kbd>⌘K</Kbd>
    </button>
  );
}

function TitleBar({ title, snapshot, compact, routes, go, search, asOf }) {
  const broken = (snapshot?.repos ?? []).some((r) => r.production_broken?.length);
  const m = snapshot?.machine;
  return (
    <header style={WINDOW_DRAG}className="grid h-10 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-border bg-sidebar pr-3 pl-[86px]">
      <div className="flex min-w-0 items-center gap-2.5 text-xs font-bold">
        <span>Desk</span>
        {title && <><span aria-hidden="true">/</span><span className="min-w-0 truncate" data-page-title="">{title}</span></>}
      </div>
      {search ? <Search compact={compact} open={search} /> : <div />}
      <div className="flex min-w-0 items-center justify-end gap-2.5">
        {asOf != null && <span title="Desk is showing what it last read. It replaces this as the server answers." className="shrink-0"><AsOf at={asOf} /></span>}
        {compact && m && <span key={m.running} data-count="running" title={machineLine(m)} className="inline-flex h-6 items-center gap-1.5 px-2 text-xs font-medium text-muted-fg tabular-nums"><span className="size-[7px] rounded-full bg-run" /><span className="min-w-[2ch] text-right">{m.running}</span></span>}
        <Pill needs={snapshot?.needs_you} count={inboxCount(snapshot)} broken={broken} onClick={routes.inbox ? () => go('/inbox') : null} />
      </div>
    </header>
  );
}

// A row of the sidebar or the rail. The open one is yellow in both themes, everything on it ink, its focus
// outline included.
const ITEM = 'relative flex w-full items-center gap-[9px] rounded-md text-left font-medium whitespace-nowrap focus-visible:-outline-offset-2';
const ON = 'bg-primary text-primary-fg focus-visible:outline-primary-fg';

// Every count here is keyed by what it says: a right-aligned figure that changes its digits is drawn afresh,
// where the same element would move and score as a layout shift.
function Counts({ running, needs, on }) {
  return (
    <span key={`${needs} ${running}`} className="ml-auto flex shrink-0 gap-1.5 text-xs font-medium tabular-nums">
      {needs > 0 && <span className={on ? undefined : 'text-needs'}>◆ {needs}</span>}
      {running > 0 && <span className={on ? undefined : 'text-run'}>● {running}</span>}
    </span>
  );
}

// `rows` in the order the window already shows them (`was`, the ids drawn last), new ones after them. The
// server lists repos, and each repo's batches, by newest pass, then by what needs you, so a changed count
// would otherwise move the rows; each window starts from the server's own order.
function keptOrder(rows, was) {
  const at = new Map(was.map((id, i) => [id, i]));
  const place = (r) => at.get(r.id) ?? was.length;
  return [...rows].sort((a, b) => place(a) - place(b));
}
function useKeptOrder(rows) {
  const was = useRef([]);
  const out = keptOrder(rows, was.current);
  useEffect(() => { was.current = out.map((r) => r.id); });
  return out;
}
// The same for a list drawn once per repo: `children` draws the rows it is given.
const KeptOrder = ({ rows, children }) => children(useKeptOrder(rows));

// The repos folded in the sidebar, kept across relaunches as their ids: a repo not listed is open.
const FOLDED_KEY = 'desk.sidebar-folded';
const readFolded = () => {
  try { const v = JSON.parse(kept('localStorage', FOLDED_KEY) ?? '[]'); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); }
};

// Whether `path` is batch `b` of repo `r`: its Queue, or the page of the ticket it is named for.
const atBatch = (path, r, b) => {
  const t = ticketAt(path);
  return path === `/repos/${b.id}` || (t?.repo === r.name && b.name === `${r.name}:${t.key}`);
};

// Which repos are folded, and `toggle(id, every)` to fold or open one, or with `every` all of them
// the way `id` goes. A folded repo opens itself when the window moves to one of its batches, or when a
// link or the palette opens one (`jumped`, new each time), the page already open included.
function useFolds(snapshot, path, jumped) {
  const [folded, setFolded] = useState(readFolded);
  const save = (next) => { keep('localStorage', FOLDED_KEY, JSON.stringify([...next])); setFolded(next); };
  const toggle = (id, every = false) => {
    const fold = !folded.has(id);
    if (every) return save(new Set(fold ? (snapshot?.repos ?? []).filter((r) => r.batches?.length).map((r) => r.id) : []));
    const next = new Set(folded);
    if (fold) next.add(id); else next.delete(id);
    return save(next);
  };
  const start = useRef(path); // the page the window opened on, which leaves the folds as they were kept
  const at = useRef(null); // the batch the window is at, once the snapshot lists it
  const last = useRef(jumped);
  useEffect(() => {
    if (jumped !== last.current) { last.current = jumped; start.current = null; at.current = null; }
    if (path !== start.current) start.current = null;
    const owner = (snapshot?.repos ?? []).find((r) => (r.batches ?? []).some((b) => atBatch(path, r, b)));
    const batch = owner?.batches.find((b) => atBatch(path, owner, b)).id ?? null;
    if (batch === at.current) return;
    at.current = batch;
    if (batch && start.current == null && folded.has(owner.id)) toggle(owner.id);
  }, [path, snapshot, jumped]);
  return { folded, toggle };
}

// A repo's row, or with `under` (its repo's id) one of its named batches, indented beneath it. `fold`
// ({ open, toggle, controls }) gives a repo with batches its chevron, which shows or hides the list
// whose id is `controls`; the row's ← folds it and → opens it.
function RepoRow({ name, title, running, needs, under = null, open, on, fold = null, children }) {
  const sub = under != null;
  const tone = on ? ON : `${sub ? 'text-muted-fg' : ''} ${open ? (sub ? 'hover:bg-sidebar-accent' : 'group-hover:bg-sidebar-accent') : ''}`;
  const cls = `${ITEM} ${sub ? 'h-[26px] pl-10 text-[12.5px]' : 'h-[33px] pl-7 text-[13px]'} pr-2.5 ${tone}`;
  const body = <><span className="min-w-0 truncate">{shortName(name)}</span><Counts running={running} needs={needs} on={on} /></>;
  const row = open ? <button type="button" onClick={open} aria-current={on ? 'page' : undefined} className={cls}>{body}</button> : <div className={cls}>{body}</div>;
  if (sub) return <li title={title} data-under={under} data-nav="repos">{row}</li>;
  const key = (e) => {
    if (!fold || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    if (fold.open === (e.key === 'ArrowLeft')) fold.toggle();
  };
  return (
    <li title={title} data-nav="repos" className="flex flex-col">
      <div onKeyDown={key} className="group relative">
        {fold && (
          <button type="button" aria-expanded={fold.open} aria-controls={fold.controls} aria-label={`${fold.open ? 'Hide' : 'Show'} ${name} tickets`}
            title={`${fold.open ? 'Hide' : 'Show'} tickets · ⌥-click for every repo`} onClick={(e) => fold.toggle(e.altKey)}
            className={`absolute top-[8.5px] left-1.5 z-10 flex size-4 items-center justify-center rounded-sm ${on ? 'text-primary-fg focus-visible:outline-primary-fg' : 'text-muted-fg group-hover:text-foreground hover:bg-foreground/7'}`}>
            <Icon name="chevron-right" size={12} className={`[stroke-width:2.25] transition-transform duration-150 ease-[cubic-bezier(.2,0,0,1)] motion-reduce:transition-none ${fold.open ? 'rotate-90' : ''}`} />
          </button>
        )}
        {row}
      </div>
      {children}
    </li>
  );
}

// How many health checks fail: the Health badge's count (desk-ui-health.mjs badges), or desk-q's list of
// failing ids where the server could not read the badges.
export const failingCount = (health) => (Array.isArray(health?.failing) ? health.failing.length : health?.failing ?? 0);

// What the sidebar and the rail both draw: the shipped screens in order, Settings apart (or null
// until it ships), and each screen's badge count.
const navOf = (snapshot, routes) => ({
  screens: shownScreens(routes),
  settings: routes.settings ? SCREENS.find((s) => s.id === 'settings') : null,
  badge: { inbox: snapshot?.inbox ? inboxCount(snapshot).n : snapshot?.needs_you?.count, workers: snapshot?.machine?.running, levers: snapshot?.levers?.figures?.needs_you,
    health: snapshot?.health && failingCount(snapshot.health), decisions: snapshot?.decisions?.count },
  usage: usageBadge(snapshot?.subscriptions),
});
// How the sidebar words a badge where the bare count would not say what it counts (screen-spec 2.3):
// the levers waiting on you as "◆ 1", Health's failing checks as "✕ 1 failing", Decisions' as "12 new".
const BADGE_TEXT = { levers: (n) => `◆ ${n}`, health: (n) => `✕ ${n} failing`, decisions: (n) => `${n} new` };
const BADGE_TONE = { inbox: 'text-needs', levers: 'text-needs', health: 'text-fail' };

// A rail badge: in the button's corner, over no more than the corner of its icon.
const RAIL_BADGE = 'absolute top-0 right-0 h-3.5 min-w-3.5 rounded-lg px-[3px] text-center text-[10px] leading-[14px] font-semibold';

// Usage & costs' figure: the fullest window a repo runs on, amber from 85%.
function UsageFigure({ u, rail = false, on = false }) {
  if (!u) return null;
  const tip = `Fullest usage window: ${u.pct}%`;
  if (rail) {
    return (
      <span key={u.pct} data-badge="usage" title={tip}
        className={`${RAIL_BADGE} ${u.hot ? 'bg-needs-solid text-[#1c1917]' : 'bg-muted text-foreground ring-1 ring-inset ring-border'}`}>
        {u.pct}
      </span>
    );
  }
  return <span key={u.pct} className={`ml-auto shrink-0 text-xs font-medium tabular-nums ${on ? '' : u.hot ? 'text-needs' : 'text-muted-fg'}`} data-badge="usage" data-hot={u.hot ? '' : undefined} title={tip}>{u.pct}%</span>;
}

// While the server is down (`reach` set) the sidebar and rail show what was kept, at full contrast (the
// title bar's "◌ As of" says when it was read), and a page the window never loaded is inert: it has
// nothing kept to show until the server is back.
const INERT = 'Opens once the server is back';
const inert = (reach, to) => reach != null && !reach(to);

// Which destination held keyboard focus when the sidebar became the rail, or the rail the sidebar, or ⌘\ hid
// it: the one drawn next takes the focus back, unless it has gone elsewhere since. A repo's row has no place
// in the rail, so it hands its focus to Repos.
function useNavFocus(held) {
  const root = useRef(null);
  useLayoutEffect(() => {
    const box = root.current;
    if (held.current && document.activeElement === document.body) focusMatch(box, 'data-nav', held.current);
    held.current = null;
    // Runs while the old rows are still in the document, so what they held can be read.
    return () => { held.current = box.contains(document.activeElement) ? document.activeElement.closest('[data-nav]')?.dataset.nav ?? null : null; };
  }, []);
  return root;
}

function Brand({ compact = false }) {
  return (
    <div className={`desk-brand flex shrink-0 items-center gap-[9px] pb-[21px] pt-[7px] ${compact ? 'justify-center' : 'px-2.5'}`} aria-hidden="true">
      <img src={dispatch} alt="" width={28} height={28} />
      {!compact && <span>Desk</span>}
    </div>
  );
}

function Sidebar({ snapshot, sized, path, routes, go, reach, folds, held, nav: { screens, settings, badge, usage } }) {
  const root = useNavFocus(held);
  const repos = useKeptOrder((snapshot?.repos ?? []).filter((r) => !r.error));
  // A repo set up with no batch yet: home lists it by name in no_batch, with nothing to count.
  const idle = (snapshot?.no_batch ?? []).filter((name) => !repos.some((r) => r.name === name));
  const broken = repos.some((r) => r.production_broken?.length);
  const item = (s) => {
    // A repo's Queue is marked on the repo's own row below, so Repos is marked only for its table.
    const on = s.id === 'repos' ? path === s.path : path.startsWith(s.path);
    return (
      <li key={s.id}>
        <button type="button" onClick={() => go(s.path)} data-nav={s.id} aria-current={on ? 'page' : undefined} aria-keyshortcuts={`Meta+${s.key}`}
          disabled={inert(reach, s.path)} title={inert(reach, s.path) ? INERT : `${s.label} ⌘${s.key}`}
          className={`${ITEM} h-[33px] px-2.5 text-[13px] disabled:opacity-50 ${on ? ON : 'enabled:hover:bg-sidebar-accent'}`}>
          <Icon name={s.icon} size={17} />
          <span className="min-w-0 truncate">{s.label}</span>
          {badge[s.id] > 0 && (
            <span key={badge[s.id]} className="ml-auto flex shrink-0 gap-1.5 text-xs font-medium tabular-nums">
              {s.id === 'inbox' && broken && <span className={`font-semibold ${on ? '' : 'text-fail'}`} title="Production is broken">!</span>}
              <span className={on ? undefined : BADGE_TONE[s.id] ?? 'text-muted-fg'} data-badge={s.id}>{BADGE_TEXT[s.id]?.(badge[s.id]) ?? badge[s.id]}</span>
            </span>
          )}
          {s.id === 'usage' && <UsageFigure u={usage} on={on} />}
        </button>
      </li>
    );
  };
  const openRepo = (id) => (routes.repos && !inert(reach, `/repos/${id}`) ? () => go(`/repos/${id}`) : null);
  return (
    <nav ref={root} aria-label="Desk" data-kept={reach ? '' : undefined}
      className="flex w-58 shrink-0 flex-col border-r border-border bg-sidebar px-2 pt-2.5 pb-2">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto *:shrink-0">
        <Brand />
        <ul>{screens.map(item)}</ul>
        {/* Last, so repos arriving with the first snapshot push nothing down. */}
        <div className="px-2.5 pt-[18px] pb-1 text-xs text-muted-fg" id="repos-label">Repositories</div>
        <ul aria-labelledby="repos-label" data-repos="">
          {sized && repos.length + idle.length === 0 && <li className="h-7 px-2.5 text-[13px] leading-7 text-muted-fg">No repos set up yet</li>}
          {repos.map((r) => {
            const batches = r.batches ?? [];
            const shut = batches.length > 0 && folds.folded.has(r.id);
            const fold = batches.length ? { open: !shut, toggle: (every) => folds.toggle(r.id, every), controls: `repo-tickets-${r.id}` } : null;
            // Folded over the open batch, the repo's own row is the selected one.
            const on = path === `/repos/${r.id}` || (shut && batches.some((b) => atBatch(path, r, b)));
            return (
              <RepoRow key={r.id} name={r.name} title={fullName(r.slug)} running={r.running} needs={r.needs_you} open={openRepo(r.id)} on={on} fold={fold}>
                {fold && (
                  <ul id={fold.controls} hidden={shut} className={shut ? undefined : 'relative flex flex-col gap-px before:absolute before:top-0.5 before:bottom-0.5 before:left-3.5 before:w-px before:bg-border'}>
                    <KeptOrder rows={batches}>{(shown) => shown.map((b) => (
                      <RepoRow key={b.id} under={r.id} name={underName(b.name, r.name)} title={b.name} running={b.running} needs={b.needs_you} open={openRepo(b.id)} on={atBatch(path, r, b)} />
                    ))}</KeptOrder>
                  </ul>
                )}
              </RepoRow>
            );
          })}
          {idle.map((name) => <RepoRow key={`idle ${name}`} name={name} title={`${name} · no batch yet`} running={0} needs={0} open={null} on={false} />)}
        </ul>
      </div>
      {settings && <ul className="shrink-0">{item(settings)}</ul>}
    </nav>
  );
}

function Rail({ path, go, reach, held, nav: { screens, settings, badge, usage } }) {
  const root = useNavFocus(held);
  // Health's badge is see-through in the dark, so on the yellow open row it sits on the rail's own colour.
  const tone = (s) => (s.id === 'inbox' ? 'bg-needs-solid text-[#1c1917]'
    : s.id === 'health' ? `${path.startsWith(s.path) ? 'bg-sidebar' : 'bg-fail-bg'} text-fail ring-1 ring-inset ring-fail-bd` : 'bg-muted text-foreground ring-1 ring-inset ring-border');
  const item = (s) => (
    <li key={s.id}>
      <button type="button" onClick={() => go(s.path)} data-nav={s.id} aria-label={s.label} title={inert(reach, s.path) ? INERT : `${s.label} ⌘${s.key}`} aria-current={path.startsWith(s.path) ? 'page' : undefined}
        aria-keyshortcuts={`Meta+${s.key}`} disabled={inert(reach, s.path)}
        className={`${ITEM} h-[33px] justify-center disabled:opacity-50 ${path.startsWith(s.path) ? ON : 'enabled:hover:bg-sidebar-accent'}`}>
        <Icon name={s.icon} size={17} />
        {badge[s.id] > 0 && (
          <span key={badge[s.id]} data-badge={s.id}
            className={`${RAIL_BADGE} ${tone(s)}`}>
            {countText(badge[s.id])}
          </span>
        )}
        {s.id === 'usage' && <UsageFigure u={usage} rail />}
      </button>
    </li>
  );
  return (
    <nav ref={root} aria-label="Desk" data-rail="" data-kept={reach ? '' : undefined}
      className="flex w-14 shrink-0 flex-col border-r border-border bg-sidebar px-2 pt-2.5 pb-2">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto *:shrink-0">
        <Brand compact />
        <ul>{screens.map(item)}</ul>
      </div>
      {settings && <ul className="shrink-0">{item(settings)}</ul>}
    </nav>
  );
}

function StatusBar({ snapshot, live }) {
  return (
    <footer className="flex h-7 shrink-0 items-center gap-1.5 border-t border-border bg-sidebar px-3 text-xs whitespace-nowrap text-muted-fg tabular-nums" data-status-bar="">
      {snapshot?.machine && <span className="min-w-0 truncate px-1.5" data-segment="machine">{machineLine(snapshot.machine)}</span>}
      <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 px-1.5" data-segment="server">
        Server {SERVER} <span aria-label={live ? 'answering' : 'not answering'} className={live ? 'text-done' : 'text-fail'}>●</span>
      </span>
    </footer>
  );
}

// `path` is the screen showing, `go` opens another, `routes` holds the screens that exist, `banners`
// the app's own banners, and `search` opens the command palette (none: the title bar has no search).
// While the server is down, `reach(path)` says whether the window loaded the page at `path` before it stopped
// (null while it answers), and `server` is the server-down banner a page shows then. `asOf` is when the
// oldest saved copy on screen was read, once past its freshness window (null for none). `sized` is whether
// how many repos there are is settled, so the sidebar can say there are none. HistoryScreen owns each visit's
// scroll position.
export function Frame({ snapshot, sized = snapshot != null, live, path, jumped = null, go, routes, title, banners = [], search = null, reach = null, server = null, asOf = null, children }) {
  const width = useWidth();
  const online = useOnline();
  const [hidden, setHidden] = useState(false);
  const now = useNow();
  const [dismissed, setDismissed] = useState(readDismissed);
  const dismiss = (v) => { writeDismissed(v); setDismissed(v); };
  const compact = width < COMPACT_BELOW;

  useEffect(() => {
    const key = (e) => {
      if (!e.metaKey || e.altKey || e.ctrlKey) return;
      if (e.key === '\\') { e.preventDefault(); setHidden((h) => !h); return; }
      const s = SCREENS.find((x) => x.key === e.key);
      if (s && routes[s.id]) { e.preventDefault(); go(s.path); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [routes, go]);

  const folds = useFolds(snapshot, path, jumped);
  const held = useRef(null);
  const side = { snapshot, path, routes, go, reach, held, nav: navOf(snapshot, routes) };
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <TitleBar title={title} snapshot={snapshot} compact={compact} routes={routes} go={go} search={search} asOf={asOf} />
      <div className="flex min-h-0 flex-1">
        {!hidden && (compact ? <Rail {...side} /> : <Sidebar {...side} sized={sized} folds={folds} />)}
        <div className="relative flex min-w-0 flex-1 flex-col">
          <Banners list={bannersFor({ snapshot, online, routes, go, now, dismissed, dismiss, system: banners, server })} />
          <div className="min-h-0 flex-1 overflow-auto">{children}</div>
        </div>
      </div>
      {!compact && <StatusBar snapshot={snapshot} live={live} />}
    </div>
  );
}
