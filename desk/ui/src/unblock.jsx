// One repo's unblock map in the app: the map itself, at /repos/<slug>/map, and the Queue's By root view. Both draw
// GET /api/unblock/<slug> (desk-ui-unblock.mjs), which is the model the page desk-q opens is written from, so the
// roots, the counts and the words are the same in all three.
import { useEffect, useRef, useState } from 'react';
import { Afresh, BTN, Callout, FIELD, matches, NoMatches, PAGE, Search, Summary, TABLE, TABLE_BOX, Tag, TD, TextLink, TH, TITLE } from './boards.jsx';
import { useMoved, useRead, useWritesBlocked } from './connection.jsx';
import { ExternalLink } from './frame.jsx';
import { Icon } from './icons.jsx';
import { useKept } from './kept.js';
import { Hold, Unanswered } from './loading.jsx';
import { mapUrl, readAgain, replaceHeld } from './resources.js';
import { inboxRootPath, MAP_ITEMS, mapPath, queueName, ticketPath } from './routes.js';
import { resultOf } from './system.jsx';
import { useNow } from './usage-figures.js';
import { passAgo, plural } from './words.js';

// How often a map on screen is read again: nothing on the change stream says a new one was built.
const AGAIN_MS = 60 * 1000;
const UPDATING_MS = 2000;
// How many of a root's tickets the Queue lists before "See all".
export const GROUP_SHOWN = 10;

const SMALL = 'mt-0.5 block text-xs font-normal text-muted-fg';
const BIG = 'block text-[26px] leading-[1.1] font-semibold tracking-tight tabular-nums';
const H2 = 'm-0 text-[17px] leading-6 font-semibold tracking-tight';
const SCROLL = `${TABLE_BOX} overflow-x-auto`;

// The map of the repo `slug` (none while null), read again as `again` moves, every minute, and every two seconds while
// the server builds a new one: useRead's answer.
export function useMap(get, slug, again) {
  const url = slug ? mapUrl(slug) : null, read = useRead(get, url, again, "desk can't read the unblock map."), updating = !!read?.body?.updating;
  useEffect(() => {
    if (!url) return undefined;
    const timer = setInterval(() => readAgain(url), updating ? UPDATING_MS : AGAIN_MS);
    return () => clearInterval(timer);
  }, [url, updating]);
  return read;
}

// Refresh now over `map`, the repo `slug`'s as last read: { busy, refused, press }. The server's answer to a press says
// it is refreshing, and so does each read until the new map is there. `refused` is what to say of a press it did
// not take, until a newer map is read.
function useRefresh(get, slug, map) {
  const [sent, setSent] = useState(null), blocked = useWritesBlocked(), busy = !!sent?.busy || !!map?.refreshing;
  const press = async () => {
    if (busy || blocked) return;
    setSent({ busy: true });
    let text = null;
    try {
      const r = await get(`${mapUrl(slug)}/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (r.ok) await replaceHeld(mapUrl(slug), await r.json()); else text = (await resultOf(r)).message;
    } catch { text = "Desk couldn't reach its server, so nothing ran."; }
    setSent(text && { at: map.at, refused: { title: "The map wasn't refreshed", text } });
  };
  return { busy, blocked, refused: sent?.at === map?.at ? sent?.refused ?? null : null, press };
}
const RefreshNow = ({ refresh: { busy, blocked, press } }) => (
  <button type="button" data-place="refresh" title={blocked ?? undefined} aria-disabled={busy || !!blocked || undefined} onClick={press} className={`${BTN} gap-1.5 aria-disabled:opacity-50`}><Icon name="rotate-cw" size={14} />{busy ? 'Refreshing…' : 'Refresh now'}</button>
);

const utc = (iso) => new Date(iso).toISOString().slice(11, 16);

// The names a root's tickets, or its question, are told by (unblock-page.mjs whyOf).
function Why({ why }) {
  if (!why.list.length) return why.text;
  const said = why.list.filter((x) => x.text != null), rest = why.list.filter((x) => x.text == null);
  return <>
    {said.map((x) => <span key={x.key} className="block"><ExternalLink text={x.key} url={x.url} where="its own page" />: {x.text}</span>)}
    {rest.length > 0 && <span className="block">{rest.map((x, i) => <span key={x.key}>{i > 0 && ', '}<ExternalLink text={x.key} url={x.url} where="its own page" /></span>)}</span>}
  </>;
}
const Who = ({ row }) => <Tag tone={row.side === 'you' ? 'warn' : 'neutral'}>{row.who.text}</Tag>;

// Where a root is acted on: the Inbox, at its group of asks, or its pull request or ticket outside.
function Action({ row, go, routes }) {
  const a = row.action;
  if (!a || (a.inbox && !routes.inbox)) return null;
  const open = () => (a.inbox ? go(row.ids.length > 1 ? inboxRootPath(row.ids[0]) : a.url) : window.desk?.openExternal?.(a.url));
  return <button type="button" className={BTN} aria-label={`${a.label}: ${row.title}`} onClick={open}>{a.label}{!a.inbox && <span aria-hidden="true">↗</span>}</button>;
}

function Note({ note, children }) {
  return (
    <Callout role="status">
      <p className="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-1"><b className="font-semibold">{note.title}</b><span>{note.text}</span>{children}</p>
      {note.detail && <p className="m-0 mt-1 text-xs break-words">{note.detail}</p>}
    </Callout>
  );
}
const NoteLink = ({ onClick, children }) => <TextLink className="ml-auto text-inherit!" onClick={onClick}>{children}</TextLink>;

// What to say of the map as a whole: a refresh was `refused`, its last update failed, nothing has rebuilt it, or tickets
// match no root.
function Notes({ map, refused, go, routes, now, items }) {
  const health = routes.health && <NoteLink onClick={() => go('/health')}>Check health<span aria-hidden="true"> →</span></NoteLink>;
  return <>
    {refused && <Note note={refused} />}
    {map.failed ? <Note note={map.failed}>{health}</Note>
      : map.stale && <Note note={{ title: 'This map may be out of date', text: `It was built ${passAgo(map.at, now)}. ${map.updating ? 'Desk is updating it now.' : 'Desk updates it every few minutes while its supervisor runs.'}` }}>{health}</Note>}
    {map.lost && <Note note={map.lost}><NoteLink onClick={items}>{map.lost.link}</NoteLink></Note>}
  </>;
}

// A map not drawn yet: being built, refused, or never built.
function NoMap({ read, slug }) {
  const map = read?.body;
  if (read?.error) return <Unanswered error={read.error} retry={() => readAgain(mapUrl(slug))} />;
  if (map?.failed && !map.updating) return <Note note={map.failed} />;
  return (
    <div className="flex flex-col gap-3.5" data-map-loading="">
      <p role="status" className="m-0 text-[13px] text-muted-fg">{map ? 'Building the unblock map…' : 'Loading the unblock map…'}</p>
      <Hold className="h-28 w-full" /><Hold className="h-40 w-full" />
    </div>
  );
}

const STATES = ['Waiting', 'Needs you', 'Put off'];
// Every held ticket: its work, its status, the root that holds it and who acts, with a search and a status filter.
function HeldTickets({ map, go, routes, keptAs }) {
  const [f, setF] = useKept(keptAs, { find: '', only: '' });
  const rows = map.items.filter((i) => (!f.only || i.state === f.only) && matches(f.find, [i.key, i.what, i.state, i.held_by, i.who]));
  return <>
    <div className="flex flex-wrap items-center gap-2.5">
      <Search label="Find a ticket" value={f.find} onChange={(find) => setF((x) => ({ ...x, find }))} />
      <select aria-label="Filter by status" value={f.only} onChange={(e) => setF((x) => ({ ...x, only: e.target.value }))} className={`${FIELD} px-2.5 font-medium`}>
        <option value="">All</option>{STATES.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
      <span role="status" data-shown="" className="ml-auto text-xs text-muted-fg tabular-nums">{rows.length} of {map.items.length} shown</span>
    </div>
    {!rows.length ? <NoMatches clear={() => setF({ find: '', only: '' })} /> : (
      <div className={SCROLL} data-sideways="">
        <table className={TABLE} aria-label="Every held ticket">
          <thead><tr>{['Ticket', 'Work', 'Status', 'Held by', 'Who acts'].map((c) => <th key={c} scope="col" className={TH}>{c}</th>)}</tr></thead>
          <tbody>
            {rows.map((i) => (
              <tr key={`${i.batch ?? ''} ${i.key}`} data-held={i.key}>
                <td className={`${TD} whitespace-nowrap`}><HeldKey item={i} name={map.name} go={go} routes={routes} /></td>
                <td className={TD}>{i.what}</td>
                <td className={TD}><Tag tone={i.state === 'Needs you' ? 'warn' : 'neutral'}>{i.state}</Tag></td>
                <td className={TD}>{i.held_by}{i.lost && <span className={SMALL}>{i.lost}</span>}</td>
                <td className={TD}>{i.who}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </>;
}
const HeldKey = ({ item, name, go, routes }) => <ExternalLink text={item.key} url={item.url} where="Jira" open={routes.ticket ? () => go(ticketPath(name, item.key)) : null} />;

function Roots({ map, at, go, routes }) {
  return (
    <div className={SCROLL} data-sideways="">
      <table className={TABLE} aria-label="What holds the queue">
        <thead><tr>{['Frees', 'Root', 'Then', 'Who acts', 'Action'].map((c) => <th key={c} scope="col" className={`${TH} ${c === 'Action' ? 'text-right!' : ''}`}>{c}</th>)}</tr></thead>
        <tbody>
          {map.rows.map((r) => {
            const on = at != null && r.ids.includes(at);
            return (
              <tr key={r.ids.join('\n')} data-root={r.title} aria-current={on || undefined} tabIndex={on ? -1 : undefined} className={`align-top outline-none ${on ? 'bg-sidebar-accent' : ''}`}>
                <td className={`${TD} w-26 whitespace-nowrap`} data-frees=""><span className={BIG}>{r.frees}</span><span className={SMALL}>{r.frees === 1 ? 'ticket' : 'tickets'}</span></td>
                <td className={TD}><b className="font-semibold">{r.title}</b><span className={`${SMALL} max-w-[46ch] break-words`}><Why why={r.why} /></span></td>
                <td className={TD}>{r.then.text}{r.then.notes.map((n) => <span key={n} className={`${SMALL} max-w-[46ch]`}>{n}</span>)}</td>
                <td className={TD}><Who row={r} />{r.who.note && <span className={SMALL}>{r.who.note}</span>}</td>
                <td className={`${TD} text-right whitespace-nowrap`}><Action row={r} go={go} routes={routes} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Cleared({ rows }) {
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="map-cleared">
      <h2 id="map-cleared" className={H2}>Cleared today</h2>
      {!rows.length ? <p className="m-0 text-[13px] text-muted-fg">No root has cleared since 00:00 UTC.</p> : (
        <div className={SCROLL} data-sideways="">
          <table className={TABLE} aria-label="Cleared today">
            <thead><tr>{['Time UTC', 'What cleared', 'Freed', 'Evidence'].map((c) => <th key={c} scope="col" className={TH}>{c}</th>)}</tr></thead>
            <tbody>
              {rows.map((x, i) => (
                <tr key={`${x.at} ${i}`}>
                  <td className={`${TD} tabular-nums`}>{x.at}</td><td className={TD}>{x.action}<span className={SMALL}>{x.whose}</span></td><td className={`${TD} tabular-nums`}>{x.freed}</td>
                  {/* A diff desk saved is a file on this computer, which the window opens nothing for: its place is named. */}
                  <td className={TD}>{!x.evidence ? null : x.evidence.url.startsWith('file:') ? <span title={decodeURIComponent(new URL(x.evidence.url).pathname)}>{x.evidence.label}</span>
                    : <TextLink onClick={() => window.desk?.openExternal?.(x.evidence.url)}>{x.evidence.label}<span aria-hidden="true"> ↗</span></TextLink>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// /repos/<slug>/map[/<at>]: `at` a root's id, whose row is marked and brought into view, or MAP_ITEMS for the table
// of tickets.
export function UnblockMap({ slug, at = null, go, get = (u, o) => fetch(u, o), snapshot, routes = {} }) {
  const repo = snapshot?.repos?.find((r) => r.slug === slug), read = useMap(get, slug, useMoved(repo, snapshot?.tickets?.[slug]));
  const map = read?.body, drawn = !!map?.at, box = useRef(null), now = useNow(AGAIN_MS), refresh = useRefresh(get, slug, map);
  const name = map?.name ?? repo?.name ?? queueName(encodeURIComponent(slug)), found = drawn && at != null && map.rows.some((r) => r.ids.includes(at));
  // Once per path, as its map is first drawn: a later read never pulls the page back to it.
  const went = useRef(null);
  const show = (to) => {
    const el = box.current?.querySelector(to === MAP_ITEMS ? '#map-items' : '[data-root][aria-current]');
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: to === MAP_ITEMS ? 'start' : 'center' });
  };
  useEffect(() => { if (drawn && at != null && went.current !== at) { went.current = at; show(at); } }, [drawn, at]);
  const c = map?.counts;
  return (
    <div ref={box} className={`${PAGE} gap-3.5`} data-map={slug}>
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className={TITLE}>Unblock map</h1>
          {drawn && <div className="ml-auto flex items-center gap-2.5">
            <p className="m-0 text-xs text-muted-fg" data-built="">{name} · Built {utc(map.at)} UTC · {map.updating ? 'updating…' : passAgo(map.at, now)}</p>
            <RefreshNow refresh={refresh} />
          </div>}
        </div>
        <span><TextLink className="text-[13px]" onClick={() => go(`/repos/${encodeURIComponent(slug)}`)}><span aria-hidden="true">← </span>{name} queue</TextLink></span>
      </header>
      {!drawn ? <NoMap read={read} slug={slug} /> : <>
        <Notes map={map} refused={refresh.refused} go={go} routes={routes} now={now} items={() => show(MAP_ITEMS)} />
        {at != null && at !== MAP_ITEMS && !found && <Note note={{ title: 'That ask is not on this map', text: 'It may have cleared, or been asked, since the map was built.' }} />}
        {map.lead && <p className="m-0 text-[13px] text-muted-fg" data-lead="">{map.lead}</p>}
        <Summary data-map-counts="" items={[['running', 'Running'], ['waiting', 'Waiting'], ['needs', 'Needs you'], ['putoff', 'Put off']].map(([id, label]) => ({ id, label, value: c[id] }))} />
        {map.empty ? (
          <section className="flex flex-col items-center gap-2 rounded-lg border border-border bg-subtle p-12 text-center">
            <h2 className={H2}>Nothing is holding the queue</h2><p className="m-0 text-[13px] text-muted-fg">{map.empty}</p>
            <button type="button" className={BTN} onClick={() => go(`/repos/${encodeURIComponent(slug)}`)}>View queue</button>
          </section>
        ) : map.rows.length > 0 && (
          <section className="mt-2 flex flex-col gap-2.5" aria-labelledby="map-roots">
            <div><h2 id="map-roots" className={H2}>What holds the queue</h2>
              <p className="m-0 mt-1 text-[13px] text-muted-fg">Roots that hold up other work come first, then the ones that free the most.</p></div>
            <Roots map={map} at={at} go={go} routes={routes} />
          </section>
        )}
        {routes.models && <p className="m-0 text-[13px] text-muted-fg">Ready tickets waiting for a model or a worker are in <TextLink onClick={() => go('/models/routing')}>Routing & capacity<span aria-hidden="true"> →</span></TextLink></p>}
        <Cleared rows={map.cleared} />
        {map.items.length > 0 && <section className="flex flex-col gap-3" aria-labelledby="map-items">
          <h2 id="map-items" tabIndex={-1} className={`${H2} outline-none`}>Every held ticket</h2>
          <HeldTickets map={map} go={go} routes={routes} keptAs={`map-find:${slug}`} />
        </section>}
      </>}
    </div>
  );
}

// ---- the Queue's By root view --------------------------------------------------------------------

// The held tickets of `map` by the root that holds them, in the map's order: [{ row, items }], each ticket under one
// root and those put off under none. With `batch`, only that batch's, and only the roots that hold any.
export function groupsOf(map, batch = null) {
  const mine = map.items.filter((i) => i.state !== 'Put off' && (batch == null || (i.batch ?? '') === batch));
  const groups = map.rows.map((row, n) => ({ row, items: mine.filter((i) => i.row === n) })).filter((g) => batch == null || g.items.length);
  return { groups, lost: mine.filter((i) => i.lost), putOff: map.items.filter((i) => i.state === 'Put off' && (batch == null || (i.batch ?? '') === batch)).length };
}

function Group({ id, title, sub, tag, action = null, items, open, turn, sizes, slug, name, go, routes }) {
  const shown = items.slice(0, GROUP_SHOWN), n = items.length;
  return (
    <section data-root-group={title} className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2.5 bg-subtle px-4 py-3.5">
        <span className={`${BIG} min-w-11`} data-holds="">{n}</span>
        <div className="min-w-0 flex-1"><h2 className="m-0 text-sm font-semibold">{title}</h2><span className={`${SMALL} line-clamp-3 break-words`}>{sub}</span></div>
        {tag}{action}
        {n > 0 && <button type="button" data-place={`show ${id}`} className={BTN} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${plural(n, 'ticket')}: ${title}`} onClick={turn}>{open ? 'Hide' : 'Show'} {plural(n, 'ticket')}</button>}
      </div>
      {open && n > 0 && <div className="overflow-x-auto border-t border-border" data-sideways={id}>
        <table className={`${TABLE} [&_th]:rounded-none!`} aria-label={`Held by ${title}`}>
          <thead><tr>{['Ticket', 'Work', 'Waits for', 'Size'].map((c) => <th key={c} scope="col" className={TH}>{c}</th>)}</tr></thead>
          <tbody>
            {shown.map((i) => (
              <tr key={`${i.batch ?? ''} ${i.key}`} data-held={i.key}>
                <td className={`${TD} whitespace-nowrap`}><HeldKey item={i} name={name} go={go} routes={routes} /></td><td className={TD}>{i.what}</td><td className={TD}>{i.waits_for ?? '–'}</td><td className={TD}>{sizes.get(i.key) ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {n > shown.length && <p className="m-0 px-4 py-2.5 text-[13px] text-muted-fg">Showing {shown.length} of {n}. <TextLink data-place={`all ${id}`} onClick={() => go(mapPath(slug, MAP_ITEMS))}>See all {n}</TextLink></p>}
      </div>}
    </section>
  );
}

// `read` is the map's (useMap), `rows` the Queue's own, for each ticket's size, and `putOff()` shows its put-off rows.
export function ByRoot({ read, get, slug, batch = null, rows, go, routes, putOff }) {
  const map = read?.body, now = useNow(AGAIN_MS), refresh = useRefresh(get, slug, map);
  // Kept out here, as the groups are drawn afresh: each one opened or shut, and how each was first drawn.
  const [turned, setTurned] = useState({}), first = useRef({});
  if (!map?.at) return <NoMap read={read} slug={slug} />;
  const { groups, lost, putOff: off } = groupsOf(map, batch), sizes = new Map(rows.map((x) => [x.key, x.size])), at = { sizes, slug, name: map.name, go, routes };
  const fold = (id, was) => { const open = turned[id] ?? (first.current[id] ??= was); return { id, open, turn: () => setTurned((t) => ({ ...t, [id]: !open })) }; };
  // What sets where each part stands: when a newer map or the Queue's sizes change it, they are drawn afresh.
  const says = JSON.stringify([refresh.refused, map.failed, map.stale && [map.updating, passAgo(map.at, now)], lost, off, groups, [...sizes]]);
  return (
    <Afresh by={says} className="flex flex-col gap-3.5" data-by-root="">
      <Notes map={{ ...map, lost: null }} refused={refresh.refused} go={go} routes={routes} now={now} />
      {lost.length > 0 && <Group key="lost" title="No known root" sub="This is usually a desk bug. Desk has logged it." tag={<Tag>Desk is on it</Tag>} items={lost} {...fold('lost', true)} {...at} />}
      {groups.map(({ row, items }, n) => (
        <Group key={row.ids.join('\n')} title={row.title} sub={<Why why={row.why} />} tag={<Who row={row} />} action={row.action?.inbox ? <Action row={row} go={go} routes={routes} /> : null} items={items} {...fold(row.ids.join('\n'), n === 0 && !lost.length)} {...at} />
      ))}
      {!groups.length && !lost.length && <p data-empty="" className="m-0 rounded-lg border border-border bg-card px-5 py-10 text-center text-[13px] text-muted-fg">Nothing is holding this queue.</p>}
      {off > 0 && <p className="m-0 text-[13px] text-muted-fg">{off} {groups.length || lost.length ? 'more ' : ''}ticket{off === 1 ? ' is' : 's are'} put off, so {off === 1 ? 'it holds' : 'they hold'} nothing. <TextLink data-place="put-off" onClick={putOff}>View {off === 1 ? 'it' : 'them'}</TextLink></p>}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <p key={map.at} className="m-0 text-xs text-muted-fg" data-built="">Map built {utc(map.at)} UTC · {map.updating ? 'updating…' : passAgo(map.at, now)}</p>
        <RefreshNow refresh={refresh} />
      </div>
    </Afresh>
  );
}
