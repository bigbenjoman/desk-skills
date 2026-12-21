// One repo's or named batch's Queue (screen-spec §5), at /repos/<id>: the header with its counts and who
// runs the passes, then every row grouped as Needs you, For a session, Running, Merging, Ready,
// Waiting, Put off and Done, as a list or (v) a board. The rows come from the server's queue
// read (desk-ui.mjs GET /api/repos/<id>, desk-q-model.mjs queuePageJson), so what each needs, starts and
// ships is desk-q's, and a row that is not a ticket (a step, an ask, a check after merge) has a `kind`.
// It reads again when its own repo's summary or ticket rows change. A ready or waiting row is moved by dragging it or with
// ⌥↑ ⌥↓ ⌥⇧↑ ⌥⇧↓, the workers set with the header's stepper, and the supervisor turned off or on
// (queue-writes.jsx).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Field, Hold, ResourceStamp, Unanswered } from './loading.jsx';
import { Icon } from './icons.jsx';
import { fullName, TicketLink, typing } from './frame.jsx';
import { focusMatch } from './history.jsx';
import { useMoved, useRead } from './connection.jsx';
import { place, readAgain, savedBody, useResource } from './resources.js';
import { useHoverPreload } from './preload.js';
import { queueName, ticketPath } from './routes.js';
import { STATE, stateOf, TEXT } from './ticket.jsx';
import { clock, WriteButton } from './system.jsx';
import { GripCell, KEEP_PLACE, placed, useMove, useSupervisor, Workers } from './queue-writes.jsx';

// Above this many, the Waiting group starts collapsed behind "Show all <n> waiting".
export const WAITING_SHOWN = 20;
export const LIVE_SESSION = 'A Claude session is running this batch instead of the supervisor.';

// How long ago a pass was, as the Repos and Queue headers say it: just now, 12m ago, 2h ago, 3d ago.
export function passAgo(iso, now = Date.now()) {
  if (!iso) return null;
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  return `${Math.floor(m / 1440)}d ago`;
}

// Who runs the passes and when the last was, as one line with its glyph's colour: { text, tone, title }.
export function passLine({ supervisor_off: off, live, run_by: by, last, next }, lastPass = null, now = Date.now()) {
  const ago = passAgo(last, now);
  if (off) return { text: `○ supervisor off${ago ? ` · last pass ${ago}` : ''}`, tone: 'ready', title: null };
  if (live && by === 'session') return { text: '● live session · /desk-autopilot', tone: 'run', title: LIVE_SESSION };
  if (live) return { text: `● ${by ?? 'supervisor'}${ago ? ` · last pass ${ago}` : ''}${next ? ` · next pass ${clock(next)}` : ''}`, tone: 'run', title: null };
  const text = lastPass ?? `■ stopped${ago ? ` · last pass ${ago}` : ''}`;
  return { text, tone: /^✕/.test(text) ? 'fail' : /^▲/.test(text) ? 'needs' : 'wait', title: null };
}

const KEY = /(\b[A-Z][A-Z0-9]*-\d+\b|\(collides\))/;
// desk-q's words for a hold on shared files: "(shared files)", or "(collides on <file>, <n> of <k> places taken; …)".
const COLLIDES = /\((shared files|collides on [^)]*)\)/;

// desk-q's WHAT IT NEEDS for a row, every key the queue knows a link to its page. A ready ticket held on
// a shared file says "(collides)", as the canvas does, with the files desk-q names in its hover.
function Need({ x, known, open, browse }) {
  const m = x.holders?.length ? x.need.match(COLLIDES) : null;
  const text = m ? x.need.replace(COLLIDES, '(collides)') : x.need;
  const files = m && m[1] !== 'shared files' ? ` (${m[1].slice('collides on '.length)})` : '';
  return text.split(KEY).map((part, i) => {
    if (part === '(collides)') {
      return <span key={i} title={`${x.key} and ${x.holders.join(', ')} change the same files${files}, so they don't run at the same time.`}
        className="underline decoration-dotted underline-offset-3">{part}</span>;
    }
    if (i % 2 && known.has(part)) return <span key={i} onClick={stopping}><TicketLink ticket={part} browse={browse} open={() => open(part)} /></span>;
    return part;
  });
}

const stopping = (e) => e.stopPropagation();
const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+$/;

function State({ x }) {
  const [glyph, word, tone] = stateOf(x);
  return <span className={`whitespace-nowrap font-medium ${TEXT[tone]}`} data-state={x.state}><span aria-hidden="true">{glyph}</span> {word}</span>;
}

// A row's key: a ticket's is its link by the link rule, an item about no ticket plain text.
// A GitHub issue or slug ticket's key has no Jira page, so only opens its ticket page.
const Key = ({ x, browse, open = null }) => (TICKET_KEY.test(x.key) ? <TicketLink ticket={x.key} browse={browse} open={open} />
  : open ? <TicketLink ticket={x.key} browse={null} open={open} /> : <span className="font-mono text-xs">{x.key}</span>);
// What clicking a row does: a ticket's row, whatever its key's kind, opens its ticket page once that route
// exists; a step, an ask or a check (a row with a `kind`) opens nothing.
const pageOf = (x, open) => (open && !x.kind ? () => open(x.key) : null);

// The groups in the list's order: id, heading, the state whose glyph and colour it takes, what an empty
// one says, and whether it is drawn only when it has rows. For a session (the checks after merge a
// session can run or read) sits under Needs you, as desk-q's does.
const GROUPS = (name) => [
  ['needs', 'Needs you', 'needs', 'Nothing needs you here.', false],
  ['follow', 'For a session', 'follow', null, true],
  ['running', 'Running', 'running', `No worker on ${name} right now.`, false],
  ['merging', 'Merging', 'merging', null, false],
  ['ready', 'Ready', 'ready', 'Nothing ready. Waiting tickets start as their blockers finish.', false],
  ['waiting', 'Waiting', 'waiting', null, false],
  ['fyi', 'For your information', 'fyi', null, true],
  ['putoff', 'Put off', 'putoff', null, true],
  ['done', 'Done', 'done', null, false],
];
// Rows' React keys: an item and a ticket row may share a key, and two items may too. A ticket's is its
// batch and key alone, so a move keeps the row it moved, and its focus, for the next ⌥ arrow.
const rowKey = (x, i) => (x.kind ? `${x.kind} ${x.key} ${i}` : `ticket ${x.batch ?? ''} ${x.key}`);
const BOARD = ['needs', 'running', 'ready', 'merging', 'waiting'];
const COLS = ['#', 'Ticket', 'State', 'What it needs', 'Starts', 'Ships', 'Title'];

function Group({ id, label, state, empty, rows, extra, shut, toggle, row }) {
  const [glyph, , tone] = STATE[state];
  const many = id === 'waiting' && rows.length > WAITING_SHOWN;
  return (
    <tbody data-group={id}>
      <tr className="border-b border-border bg-subtle">
        <th colSpan={COLS.length} scope="rowgroup" className="px-5 py-1.5 text-left text-[13px] font-medium">
          <span className="flex items-center gap-2">
            <button type="button" onClick={toggle} aria-expanded={!shut} disabled={!rows.length} className="flex items-center gap-1.5 rounded-sm disabled:cursor-default">
              <span className="text-muted-fg"><Icon name={shut ? 'chevron-right' : 'chevron-down'} size={14} /></span>
              <span className={TEXT[tone]} aria-hidden="true">{glyph}</span>{label}
            </button>
            <span className="font-normal text-muted-fg tabular-nums">· {rows.length}</span>
            {!rows.length && empty && <span className="ml-2 font-normal text-muted-fg">{empty}</span>}
            {rows.length > 0 && extra && <span className="ml-1.5 font-normal text-muted-fg">{extra}</span>}
          </span>
        </th>
      </tr>
      {!shut && rows.map(row)}
      {shut && many && (
        <tr><td colSpan={COLS.length} className="py-1.5 pl-13">
          <button type="button" onClick={toggle} className="text-[12.5px] font-medium text-muted-fg underline-offset-3 hover:text-foreground hover:underline">Show all {rows.length} waiting</button>
        </td></tr>
      )}
    </tbody>
  );
}

// A ticket waiting to start has a place in the spawn order the person can change; one running, finishing
// or merging keeps its place.
const keepsPlace = (x) => !x.kind && (x.group === 'running' || x.group === 'merging' || x.state === 'finishing');
const movable = (x) => !x.kind && (x.group === 'ready' || x.group === 'waiting') && x.pos != null && !keepsPlace(x);
// A row a dragged ticket may be dropped on: any with a place in the same batch's spawn order, a running
// one included, so a drop on the row at 1 puts the ticket first.
const dropsOn = (x, from) => from && from.key !== x.key && !x.kind && x.pos != null && (x.batch ?? null) === from.batch;

function List({ id, q, name, open, known, page, mover, hover }) {
  const [toggled, setToggled] = useState(() => LEFT.get(id)?.toggled ?? {});
  useEffect(() => { leave(id, { toggled }); }, [id, toggled]);
  // The row focused when this Queue was left is focused again as it opens, where it is still listed.
  const table = useRef(null);
  useLayoutEffect(() => {
    const k = LEFT.get(id)?.focus;
    if (k) focusMatch(table.current, 'data-row', k);
  }, [id]);
  const focused = (e) => { const k = e.target.closest?.('[data-row]')?.dataset.row; if (k) leave(id, { focus: k }); };
  // The row being dragged, { key, batch }: read by the drop in the same event turn as the drag's start, so not state.
  const dragging = useRef(null);
  const by = (g) => q.rows.filter((x) => x.group === g);
  const shutAt = (g, n) => toggled[g] ?? (g === 'done' || (g === 'waiting' && n > WAITING_SHOWN));
  const noSlot = q.figures?.workers?.ready_no_place ?? 0;
  const { pending, busy, move } = mover;
  // The ticket a key moved: a browser can drop focus from a row the list moves, so it goes back to it
  // until the person focuses something else.
  const focusOn = useRef(null);
  useLayoutEffect(() => {
    const k = focusOn.current;
    if (!k) return;
    const a = document.activeElement;
    if (a && a !== document.body) { if (a.dataset?.row !== k) focusOn.current = null; return; }
    [...document.querySelectorAll('[data-row]')].find((el) => el.dataset.row === k && !el.dataset.kind)?.focus();
  });
  // ⌥↑ ⌥↓ one place, ⌥⇧↑ to the top and ⌥⇧↓ to the bottom, as a drag there would.
  const keys = (x) => (e) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    if (busy) return;
    focusOn.current = x.key;
    const up = e.key === 'ArrowUp';
    // The last place in the ticket's batch: down from it goes nowhere, as up from 1 does.
    const end = Math.max(...q.rows.filter((y) => !y.kind && y.pos != null && (y.batch ?? null) === (x.batch ?? null)).map((y) => y.pos));
    if (!up && x.pos >= end) return;
    const to = e.shiftKey ? (up ? 1 : 'last') : x.pos + (up ? -1 : 1);
    if (to === 'last' || (to >= 1 && to !== x.pos)) move(x.key, to, x);
  };
  const drop = (x) => (e) => {
    e.preventDefault();
    const from = dragging.current;
    dragging.current = null;
    if (dropsOn(x, from) && !busy) move(from.key, x.pos, from);
  };
  const row = (x, i) => {
    const can = movable(x);
    const moving = pending?.key === x.key && !pending.settled && !x.kind;
    const click = pageOf(x, page);
    return (
    <tr key={rowKey(x, i)} data-row={x.key} data-kind={x.kind} data-moving={moving || undefined} tabIndex={can ? 0 : undefined}
      data-preload={click && !x.kind ? ticketPath(q.repo, x.key) : undefined}
      onKeyDown={can ? keys(x) : undefined} onDragOver={(e) => { if (dropsOn(x, dragging.current)) e.preventDefault(); }}
      onDrop={drop(x)} onClick={click ?? undefined}
      className={`group border-b border-faint align-top hover:bg-muted ${click ? 'cursor-pointer' : ''} ${moving ? 'border-l-2 border-l-run' : ''}`}>
      <td className="w-10 px-2 py-2 text-right font-mono text-xs whitespace-nowrap text-muted-fg tabular-nums" title={keepsPlace(x) ? KEEP_PLACE : undefined}>
        {/* A click on the grip is the start of a move, not the row's click. */}
        <span onClick={stopping}><GripCell movable={can} moving={moving} busy={busy}
          onDragStart={(e) => { e.dataTransfer?.setData('text/plain', x.key); dragging.current = { key: x.key, batch: x.batch ?? null }; }} onDragEnd={() => { dragging.current = null; }} /></span>
        {moving ? null : x.pos ?? '–'}
      </td>
      {/* The key's own click (⌘-click opens Jira) stays its own, not the row's too. */}
      <td className="px-3 py-2 whitespace-nowrap"><span onClick={stopping}><Key x={x} browse={q.jira_browse} open={click} /></span></td>
      <td className="px-3 py-2"><State x={x} /></td>
      <td className="max-w-[44ch] px-3 py-2" data-need=""><Need x={x} known={known} open={open} browse={q.jira_browse} /></td>
      <td className="px-3 py-2 whitespace-nowrap tabular-nums">{x.starts}</td>
      <td className="px-3 py-2 whitespace-nowrap tabular-nums">{x.ships}</td>
      <td className="max-w-0 truncate px-3 py-2 text-muted-fg" title={x.title ?? ''}>{x.title ?? ''}</td>
    </tr>
    );
  };
  return (
    <table ref={table} {...hover} onFocus={(e) => { focused(e); hover?.onFocus(e); }} className="w-full border-collapse text-[13px]">
      <thead className="sticky top-0 z-10 bg-background">
        <tr className="border-b border-border text-left text-xs text-muted-fg">
          {COLS.map((c) => <th key={c} scope="col" className={`px-3 py-2 font-medium ${c === '#' ? 'w-10 px-2 text-right' : ''} ${c === 'Title' ? 'w-[34%]' : ''}`}>{c}</th>)}
        </tr>
      </thead>
      {GROUPS(name).map(([id, label, state, empty, onlyWithRows]) => {
        const rows = by(id);
        if (onlyWithRows && !rows.length) return null;
        const shut = shutAt(id, rows.length) && rows.length > 0;
        return <Group key={id} id={id} label={label} state={state} empty={empty} rows={rows} shut={shut} row={row}
          extra={id === 'ready' && noSlot > 0 ? `${noSlot} with no free slot` : null}
          toggle={() => setToggled((t) => ({ ...t, [id]: !shut }))} />;
      })}
    </table>
  );
}

function Board({ q, open, known, page }) {
  const done = q.rows.filter((x) => x.group === 'done').length;
  return (
    <div className="flex min-w-0 flex-col gap-3 p-5">
      <div className="grid grid-cols-5 gap-3" data-board="">
        {BOARD.map((g) => {
          const [, label, state] = GROUPS(q.name).find(([id]) => id === g);
          const [glyph, , tone] = STATE[state];
          const rows = q.rows.filter((x) => x.group === g);
          return (
            <section key={g} data-column={g} className="flex min-w-0 flex-col gap-2 rounded-lg bg-subtle p-2">
              <h2 className="flex items-center gap-1.5 px-1 py-1 text-[13px] font-semibold">
                <span className={TEXT[tone]} aria-hidden="true">{glyph}</span>{label}<span className="font-normal text-muted-fg tabular-nums" data-count="">{rows.length}</span>
              </h2>
              {rows.map((x, i) => (
                <article key={rowKey(x, i)} data-kind={x.kind} className="flex flex-col gap-1.5 rounded-md border border-border bg-card px-3 py-2.5 text-[12.5px]">
                  <span className="flex items-center gap-2">
                    <Key x={x} browse={q.jira_browse} open={pageOf(x, page)} />
                    {(x.lane || x.size) && <span className="rounded-sm border border-border px-1 text-[11px] text-muted-fg">{[x.lane, x.size].filter(Boolean).join(' · ')}</span>}
                  </span>
                  {x.title && <span className="line-clamp-2 text-[13px] leading-[18px]">{x.title}</span>}
                  {x.need && <span className="text-muted-fg"><Need x={x} known={known} open={open} browse={q.jira_browse} /></span>}
                </article>
              ))}
            </section>
          );
        })}
      </div>
      <p className="m-0 text-[12.5px] text-muted-fg" data-done=""><span className="text-done" aria-hidden="true">✓</span> {done} done</p>
    </div>
  );
}

function Header({ q, readAt, name, view, setView, go, now, get, id, sup, off }) {
  const f = q.figures ?? {};
  const line = passLine({ ...(q.passes ?? {}), supervisor_off: off }, f.last_pass, now);
  const counts = [
    ['needs', f.needs_you ? `${f.needs_you} needs you` : 'nothing needs you'], ['running', `${f.running ?? 0} running`], ['ready', `${f.ready ?? 0} ready`],
    ['merging', `${f.merging ?? 0} merging`], ['waiting', `${f.waiting ?? 0} waiting`], ['done', `${f.done ?? 0} done`],
  ];
  const seg = (v, icon, label) => (
    <button type="button" aria-pressed={view === v} onClick={() => setView(v)} title={`${label} (v)`}
      className={`inline-flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-[12.5px] font-medium ${view === v ? 'bg-background shadow-sm ring-1 ring-border' : 'text-muted-fg hover:text-foreground'}`}>
      <Icon name={icon} size={14} />{label}
    </button>
  );
  return (
    <header className="flex flex-col gap-2.5 border-b border-border px-5 pt-4 pb-3">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-xs text-muted-fg">
        <button type="button" onClick={() => go('/repos')} className="rounded-sm hover:text-foreground hover:underline">Repos</button>
        <Icon name="chevron-right" size={12} /><b className="font-medium text-foreground">{name}</b>
      </nav>
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-baseline gap-2.5">
            <h1 className="m-0 text-xl font-semibold tracking-tight">{name}</h1>
            <span className="text-[13px] text-muted-fg">{q.slug ? fullName(q.slug) : null}</span>
          </div>
          <p className="m-0 flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] tabular-nums" data-counts="">
            {counts.map(([s, text]) => <span key={s} className={TEXT[STATE[s][2]]}><span aria-hidden="true">{STATE[s][0]}</span> <span className="text-foreground"><Field value={q.unread ? null : text} pending={q.pending} width={s === 'needs' ? '18ch' : '12ch'} /></span></span>)}
          </p>
        </div>
        <div className="ml-auto flex items-start gap-4">
          {/* Unread, the stepper's place is held, so it fills in without moving the View switch. */}
          {q.unread ? <Hold pending={q.pending} className="h-8 w-40" /> : q.controls && <Workers key={id} get={get} id={id} controls={q.controls} readAt={readAt} />}
          <span className="inline-flex rounded-md bg-muted p-0.5" role="group" aria-label="View">{seg('list', 'list', 'List')}{seg('board', 'kanban', 'Board')}</span>
        </div>
      </div>
      <p className="m-0 flex items-center gap-2 text-[12.5px] text-muted-fg">
        <ResourceStamp url={queueUrl(id)} /><span data-passes="" title={line.title ?? undefined}><span className={TEXT[line.tone]}>{q.unread ? '' : line.text.slice(0, 1)}</span>{q.unread ? <Hold pending={q.pending} className="w-48 h-4">—</Hold> : line.text.slice(1)}</span>
        {q.passes?.run_by === 'supervisor' && !off && sup.phase?.kind !== 'running' && (
          <button type="button" onClick={sup.ask} className="rounded-sm text-muted-fg underline-offset-3 hover:text-foreground hover:underline">Turn off…</button>
        )}
      </p>
      {sup.phase?.text && (
        <p role={sup.phase.kind === 'failed' ? 'alert' : 'status'} data-supervisor-note=""
          className={`m-0 text-[12.5px] ${sup.phase.kind === 'failed' ? 'text-fail' : 'text-muted-fg'}`}>{sup.phase.text}</p>
      )}
    </header>
  );
}

const queueUrl = (id) => `/api/repos/${encodeURIComponent(id)}`;
const MOVED_FRESH_MS = 2000;
// How each Queue was left in this window, by id: { view, toggled, focus }, so one opened again is drawn
// as it was left.
const LEFT = place('queue');
const leave = (id, part) => LEFT.set(id, { ...LEFT.get(id), ...part });

// /repos/<id>: <id> is the snapshot's repos[].id, or a named batch's <slug>:<batch>. Each Queue is drawn
// afresh, so a write still running on the one left can't change the next one's state. Moving to a Queue
// the window holds no rows for keeps the one left on screen, inert, until the new one's read answers.
export function Queue(props) {
  const raw = props.path.slice('/repos/'.length);
  let id = raw;
  try { id = decodeURIComponent(raw); } catch { /* keep it as it came */ }
  const [shown, setShown] = useState({ id, raw });
  const next = useResource(props.get ?? fetchAny, shown.id !== id && !savedBody(queueUrl(id)) ? queueUrl(id) : null);
  const moving = shown.id !== id && !savedBody(queueUrl(id)) && !next.data && !next.isError;
  // The Queue whose rows were read here to move to it: it opens on that read, not a second one. Any
  // other Queue opened, again or for the first time, reads as it opens.
  const pre = useRef(null);
  if (shown.id !== id && next.data) pre.current = id;
  useEffect(() => { if (shown.id !== id && !moving) setShown({ id, raw }); }, [id, raw, moving]);
  const on = moving ? shown : { id, raw };
  return (
    <div className="contents" inert={moving || undefined} aria-busy={moving || undefined}>
      <QueueOf key={on.id} {...props} id={on.id} raw={on.raw} fresh={pre.current === on.id ? MOVED_FRESH_MS : 0} />
    </div>
  );
}
const fetchAny = (u, o) => fetch(u, o);

function QueueOf({ id, raw, go, snapshot, routes = {}, get =(u, o) => fetch(u, o), now = Date.now(), fresh = 0 }) {
  // Read again only when this repo's summary or ticket rows change; a named batch's id is `<slug>:<batch>`.
  const slug = id.split(':')[0];
  const summary = snapshot?.repos?.find((r) => r.slug === slug), tickets = snapshot?.tickets?.[slug];
  // A repo with no batch has neither, so it reads again once home's no_batch stops naming it.
  const named = useRef(null);
  const gone = !summary && !tickets && named.current != null && Array.isArray(snapshot?.no_batch) && !snapshot.no_batch.includes(named.current);
  const again = useMoved(summary, tickets, gone);
  // A Queue just read to be moved to is not read again as it opens.
  const read = useRead(get, queueUrl(id), again, undefined, { fresh });
  named.current = read?.body?.name ?? named.current;
  const [view, setView] = useState(() => LEFT.get(id)?.view ?? 'list');
  useEffect(() => { leave(id, { view }); }, [id, view]);
  useEffect(() => {
    const key = (e) => {
      if (e.key !== 'v' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || typing(e)) return;
      setView((v) => (v === 'list' ? 'board' : 'list'));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const q = read?.body;
  const name = q?.name ?? queueName(raw);
  const mover = useMove(get, id, q?.rows);
  // The row the pointer rests on, or focus lands on, has its ticket page preloaded (preload.js).
  const hover = useHoverPreload(get, snapshot);
  // What a supervisor write that took left it as, until the queue read again says otherwise.
  const [turned, setTurned] = useState(null);
  const readOff = q?.passes?.supervisor_off;
  useEffect(() => { setTurned(null); }, [readOff]);
  const sup = useSupervisor(get, q?.slug, q?.repo ?? name, q?.figures?.needs_you ?? 0, (on) => setTurned({ off: !on }));
  // With no rows to draw (none read yet, or the read refused), the header stands and only the rows'
  // place says why: a placeholder while pending, else a dash and the inline error with Try again.
  const error = read?.error ?? (q?.error ? `desk can't read ${name}'s queue: ${q.error}` : null);
  if (!q || q.error) return <div className="flex min-h-full flex-col">
    <Header q={{ figures: {}, passes: {}, unread: true, pending: !read }} name={name} view={view} setView={setView} go={go} now={now} get={get} id={id} sup={sup} />
    <div className="p-5">{error ? <Unanswered error={error} retry={() => readAgain(queueUrl(id))} /> : <Hold className="h-9 w-full" />}</div>
  </div>;
  const open = (key) => go(ticketPath(q.repo, key));
  // A row's own ticket page, drawn only once the ticket route exists (§1.9).
  const page = routes.ticket ? open : null;
  const known = new Set(q.rows.flatMap((x) => [x.key, ...(x.behind ?? []), ...(x.holders ?? [])]));
  const off = turned ? turned.off : !!readOff;
  const shown = { ...q, rows: placed(q.rows, mover.pending) };
  return (
    <div className="flex min-h-full flex-col">
      <Header q={q} readAt={read.at} name={name} view={view} setView={setView} go={go} now={now} get={get} id={id} sup={sup} off={off} />
      {sup.confirm}
      {mover.note && <p role="status" data-moved="" className="m-0 border-b border-border px-5 py-2 text-[13px]">{mover.note}</p>}
      {mover.alert && (
        <div role="alert" data-move-alert="" className="flex min-h-10 items-center gap-2.5 border-b border-b-fail-bd bg-fail-bg px-5 py-1.5 text-[13px]">
          <span className="text-fail" aria-hidden="true">▲</span><span>{mover.alert.text}</span>
          {mover.alert.again && <span className="ml-auto"><WriteButton variant="outline" onClick={mover.alert.again}>Try again</WriteButton></span>}
        </div>
      )}
      {off && (
        <div role="status" data-banner="supervisor-off" className="flex min-h-12 items-center gap-2.5 border-b border-b-needs-bd bg-needs-bg px-5 text-[13px]">
          <span className="text-needs"><Icon name="pause" size={14} /></span>
          <span className="font-medium">The supervisor is off for {name}, so nothing moves.</span>
          <WriteButton variant="outline" disabled={sup.phase?.kind === 'running'} onClick={sup.on}>Turn on</WriteButton>
          <span className="ml-auto text-[12.5px] text-muted-fg">Or run /desk-autopilot in a session.</span>
        </div>
      )}
      {(q.unreadable ?? []).map((text) => (
        <p key={text} role="alert" data-banner="unreadable" className="m-0 border-b border-b-fail-bd bg-fail-bg px-5 py-2.5 text-[13px]">
          <span className="text-fail" aria-hidden="true">▲</span> {text}
        </p>
      ))}
      {view === 'board' ? <Board q={q} open={open} known={known} page={page} /> : <List id={id} q={shown} name={name} open={open} known={known} page={page} mover={mover} hover={hover} />}
    </div>
  );
}
