// One repo's or named batch's Queue (screen-spec §5, drawn as the approved Dispatch boards), at
// /repos/<id>: the header with its counts and who runs the passes, a search and a status filter, then every
// row grouped as Needs you, For a session, Running, Merging, Ready,
// Waiting, Put off and Done, as a list or (v) a board. The rows come from the server's queue
// read (desk-ui.mjs GET /api/repos/<id>, desk-q-model.mjs queuePageJson), so what each needs, starts and
// ships is desk-q's, and a row that is not a ticket (a step, an ask, a check after merge) has a `kind`.
// Its By root tab groups the held tickets by the root that holds them, from the repo's unblock map (unblock.jsx),
// which also names the root beside each held ticket in the list.
// It reads again when its own repo's summary or ticket rows change. A ready or waiting row is moved by dragging it or with
// ⌥↑ ⌥↓ ⌥⇧↑ ⌥⇧↓, the workers set with the header's stepper, and the supervisor turned off or on
// (queue-writes.jsx).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Afresh, BTN,FIELD, matches, NoMatches, PAGE, Results, Search, Summary, TABLE, TABLE_BOX, TD, TextLink, TH, TITLE } from './boards.jsx';
import { Hold, ResourceStamp, Unanswered } from './loading.jsx';
import { Icon } from './icons.jsx';
import { fullName, TicketLink, typing } from './frame.jsx';
import { useMoved, useRead } from './connection.jsx';
import { place, queueUrl, readAgain, savedBody, useResource } from './resources.js';
import { useHoverPreload, useRowPages } from './preload.js';
import { inboxRepoPath, mapPath, queueName, ticketPath, workerPath } from './routes.js';
import { stageOf, STATE, StateTag, TEXT } from './ticket.jsx';
import { clock, WriteButton } from './system.jsx';
import { GripCell, KEEP_PLACE, placed, useMove, useSupervisor, Workers, WORKERS_ROOM } from './queue-writes.jsx';
import { ByRoot, useMap } from './unblock.jsx';
import { passAgo, TICKET_KEY } from './words.js';

// Above this many, the Waiting group starts collapsed behind "Show all <n> waiting".
export const WAITING_SHOWN = 20;
export const LIVE_SESSION = 'A Claude session is running this batch instead of the supervisor.';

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
// And for a running ticket, "stage 4/9 verify since 09:53": its stage has a column of its own.
const SINCE = /^stage .+? since (?=\d)/;

// desk-q's WHAT IT NEEDS for a row, every key the queue knows a link to its page. A ready ticket held on
// a shared file says "(collides)", as the canvas does, with the files desk-q names in its hover.
function Need({ x, known, open, browse }) {
  const m = x.holders?.length ? x.need.match(COLLIDES) : null;
  const text = m ? x.need.replace(COLLIDES, '(collides)') : x.stage != null ? x.need.replace(SINCE, 'At this stage since ') : x.need;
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

// Where a row is in its work: a running ticket's stage opens its worker, where that screen exists.
function Stage({ x, worker }) {
  const stage = x.kind ? null : stageOf(x);
  if (!stage) return <span className="text-muted-fg">–</span>;
  if (x.state !== 'running' || !worker) return stage;
  return <TextLink data-place="stage" title={`Open ${x.key}'s worker`} onClick={() => worker(x.key)}>{stage}</TextLink>;
}

// The root that holds a ticket, over who acts on it, or a dash for one that nothing holds.
const HeldBy = ({ item }) => (item ? <><span className="line-clamp-2" title={item.held_by}>{item.held_by}</span><span className="mt-0.5 block text-xs text-muted-fg">{item.who}</span></> : <span className="text-muted-fg">–</span>);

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
const COLS = ['#', 'Ticket', 'Work', 'Status', 'Stage', 'Held by', 'Last decision', 'Starts', 'Ships'];
// The groups the status filter offers, in their order: id and heading.
const OFFERED = ['running', 'ready', 'needs', 'merging', 'waiting', 'putoff', 'done'].map((g) => ({ id: g, label: GROUPS('').find(([id]) => id === g)[1] }));
// The header's figures. Held is every ticket that waits, needs the person or is put off, as the unblock map counts them.
const isHeld = (x) => !x.kind && ['needs', 'waiting', 'putoff'].includes(x.group);
const countsOf = (f, rows) => [['running', 'Running', f.running], ['ready', 'Ready', f.ready], ['held', 'Held', rows.filter(isHeld).length], ['merging', 'Merging', f.merging], ['done', 'Done', f.done]]
  .map(([id, label, value]) => ({ id, label, value: value ?? 0 }));
// The held tickets of an unblock map by batch and key, as a row names its own.
const heldKey = (x) => `${x.batch ?? ''} ${x.key}`;
const heldBy = (map) => new Map((map?.items ?? []).map((i) => [heldKey(i), i]));
// The words that set how wide the list's columns are, and the roots, which are read after the rows: new ones
// move what is beside and under them, so the rows are then drawn afresh. Rows that only change places, or one
// with a new title as tall as its last (useTitleLines), are drawn in place.
const wordsOf = (rows, held) => JSON.stringify([[...new Set((rows ?? []).map((x) => JSON.stringify([x.state, x.stage, x.need, x.starts, x.ships])))].sort(),
  [...held].map(([k, i]) => [k, i.held_by, i.who])]);
// The rows the search and the status filter leave.
const narrowed = (rows, { find, only }, held) => rows.filter((x) => (!only || x.group === only) && matches(find, [x.key, x.title, x.need, x.kind ? null : stageOf(x), isHeld(x) ? held.get(heldKey(x))?.held_by : null]));

function Group({ id, label, state, empty, rows, extra, shut, fixed, toggle, row }) {
  const [glyph, , tone] = STATE[state];
  const many = id === 'waiting' && rows.length > WAITING_SHOWN;
  return (
    <tbody data-group={id}>
      <tr>
        <th colSpan={COLS.length} scope="rowgroup" className="border-b border-border px-2 py-1.5 text-left text-[13px] font-medium min-[1080px]:px-2.5">
          <span className="flex items-center gap-2">
            <button type="button" onClick={toggle} aria-expanded={!shut} disabled={!rows.length || fixed} className="flex items-center gap-1.5 rounded-sm disabled:cursor-default">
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

// Focus on a ticket's row or card: the row itself where it can be moved, else its key's link.
const focusRow = (el) => (el?.tabIndex >= 0 ? el : el?.querySelector('[data-key] a'))?.focus({ preventScroll: true });

// The ticket focused when this Queue was left is focused again as its rows (named by `attr`) are drawn, where
// it is still listed. Not while something else has focus: a search that matches again draws the rows afresh
// under the person typing it.
function useLeftFocus(id, attr) {
  const box = useRef(null);
  useLayoutEffect(() => {
    const k = LEFT.get(id)?.focus, at = document.activeElement;
    if (!k || (at && at !== document.body)) return;
    focusRow([...box.current.querySelectorAll(`[${attr}]`)].find((el) => el.getAttribute(attr) === k && !el.dataset.kind));
  }, [id, attr]);
  const focused = (e) => { const k = e.target.closest?.(`[${attr}]`)?.getAttribute(attr); if (k) leave(id, { focus: k }); };
  return [box, focused];
}

// Goes up when new `rows` give a title already in `box` another height, a line more or less, which moves every
// row under it. It is measured before the paint, so rows drawn afresh by it are never seen to move.
function useTitleLines(box, rows) {
  const last = useRef(new Map());
  const [n, setN] = useState(0);
  useLayoutEffect(() => {
    const had = last.current;
    last.current = new Map([...box.current.querySelectorAll('[data-title]')].map((el) => [el.dataset.title, el.offsetHeight]));
    if ([...last.current].some(([k, h]) => had.has(k) && had.get(k) !== h)) setN((x) => x + 1);
  }, [box, rows]);
  return n;
}

// `rows` are q's that the search and filter leave; `narrow` is whether either is set, which opens every group.
// `drawn` (wordsOf) draws the table afresh when it changes.
function List({ id, q, rows: listed, held, drawn, narrow, name, open, known, page, worker, mover, hover, get }) {
  const [toggled, setToggled] = useState(() => LEFT.get(id)?.toggled ?? {});
  useEffect(() => { leave(id, { toggled }); }, [id, toggled]);
  const [table, focused] = useLeftFocus(id, 'data-row');
  const lines = useTitleLines(table, q.rows);
  useRowPages(table, get, id.split(':')[0]);
  // The row being dragged, { key, batch }: read by the drop in the same event turn as the drag's start, so not state.
  const dragging = useRef(null);
  const by = (g) => listed.filter((x) => x.group === g);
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
  // ↩ on the row opens its page, as a click does. ⌥↑ ⌥↓ one place, ⌥⇧↑ to the top and ⌥⇧↓ to the
  // bottom, as a drag there would.
  const keys = (x, click) => (e) => {
    if (e.key === 'Enter' && e.target === e.currentTarget && click) { e.preventDefault(); click(); return; }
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
      onKeyDown={can ? keys(x, click) : undefined} onDragOver={(e) => { if (dropsOn(x, dragging.current)) e.preventDefault(); }}
      onDrop={drop(x)} onClick={click ? (e) => { focusRow(e.currentTarget); click(); } : undefined}
      className={`group align-top hover:bg-subtle ${click ? 'cursor-pointer' : ''} ${moving ? '[&>td:first-child]:shadow-[inset_2px_0_0_var(--run)]' : ''}`}>
      <td className="w-10 px-2 py-3 text-right font-mono text-xs leading-5 whitespace-nowrap text-muted-fg tabular-nums" title={keepsPlace(x) ? KEEP_PLACE : undefined}>
        {/* A click on the grip is the start of a move, not the row's click. */}
        <span onClick={stopping}><GripCell movable={can} moving={moving} busy={busy}
          onDragStart={(e) => { e.dataTransfer?.setData('text/plain', x.key); dragging.current = { key: x.key, batch: x.batch ?? null }; }} onDragEnd={() => { dragging.current = null; }} /></span>
        {moving ? null : x.pos ?? '–'}
      </td>
      {/* The key's own click (⌘-click opens Jira) stays its own, not the row's too. */}
      <td className={`${TD} whitespace-nowrap [&_a]:text-focus`}><span data-key="" onClick={stopping}><Key x={x} browse={q.jira_browse} open={click} /></span></td>
      <td className={`${TD} w-[22%] min-w-40 min-[1200px]:w-[28%]`}><span data-title={rowKey(x, i)} className="line-clamp-2" title={x.title ?? ''}>{x.title ?? ''}</span></td>
      <td className={TD}><StateTag t={x} data-state={x.state} /></td>
      <td className={`${TD} whitespace-nowrap`}><Stage x={x} worker={worker} /></td>
      <td className={`${TD} max-w-[26ch] break-words`} data-held-by=""><HeldBy item={isHeld(x) ? held.get(heldKey(x)) : null} /></td>
      <td className={`${TD} max-w-[44ch]`} data-need=""><Need x={x} known={known} open={open} browse={q.jira_browse} /></td>
      <td className={`${TD} whitespace-nowrap tabular-nums`}>{x.starts}</td>
      <td className={`${TD} whitespace-nowrap tabular-nums`}>{x.ships}</td>
    </tr>
    );
  };
  return (
    <Afresh by={`${lines} ${drawn}`} className={TABLE_BOX}>
      <table ref={table} {...hover} onFocus={(e) => { focused(e); hover?.onFocus(e); }} className={TABLE}>
        <thead className="sticky top-0 z-10">
          <tr>{COLS.map((c) => <th key={c} scope="col" className={`${TH} ${c === '#' ? 'text-right! px-2!' : ''}`}>{c}</th>)}</tr>
        </thead>
        {GROUPS(name).map(([id, label, state, empty, onlyWithRows]) => {
          const rows = by(id);
          if ((onlyWithRows || narrow) && !rows.length) return null;
          const shut = !narrow && shutAt(id, rows.length) && rows.length > 0;
          return <Group key={id} id={id} label={label} state={state} empty={empty} rows={rows} shut={shut} fixed={narrow} row={row}
            extra={!narrow && id === 'ready' && noSlot > 0 ? `${noSlot} with no free slot` : null}
            toggle={() => setToggled((t) => ({ ...t, [id]: !shut }))} />;
        })}
      </table>
    </Afresh>
  );
}

function Board({ id, q, rows: listed, held, drawn, open, known, page }) {
  const [box, focused] = useLeftFocus(id, 'data-card');
  const lines = useTitleLines(box, q.rows);
  const done = listed.filter((x) => x.group === 'done').length;
  return (
    <Afresh by={`${lines} ${drawn}`}><div ref={box} onFocus={focused} className="flex min-w-0 flex-col gap-3">
      <div className="grid grid-cols-5 gap-3" data-board="">
        {BOARD.map((g) => {
          const [, label, state] = GROUPS(q.name).find(([id]) => id === g);
          const [glyph, , tone] = STATE[state];
          const rows = listed.filter((x) => x.group === g);
          return (
            <section key={g} data-column={g} className="flex min-w-0 flex-col gap-2 rounded-lg bg-subtle p-2">
              <h2 className="flex items-center gap-1.5 px-1 py-1 text-[13px] font-semibold">
                <span className={TEXT[tone]} aria-hidden="true">{glyph}</span>{label}<span className="font-normal text-muted-fg tabular-nums" data-count="">{rows.length}</span>
              </h2>
              {rows.map((x, i) => (
                <article key={rowKey(x, i)} data-card={x.key} data-kind={x.kind}className="flex flex-col gap-1.5 rounded-md border border-border bg-card px-3 py-2.5 text-[12.5px]">
                  <span className="flex items-center gap-2">
                    <span data-key=""><Key x={x} browse={q.jira_browse} open={pageOf(x, page)} /></span>
                    {(x.lane || x.size) && <span className="rounded-sm border border-border px-1 text-[11px] text-muted-fg">{[x.lane, x.size].filter(Boolean).join(' · ')}</span>}
                  </span>
                  {/* Drawn with no title too, at no height, so useTitleLines sees one arrive. */}
                  <span data-title={rowKey(x, i)} className={x.title ? 'line-clamp-2 text-[13px] leading-[18px]' : 'hidden'}>{x.title}</span>
                  {x.need && <span className="text-muted-fg"><Need x={x} known={known} open={open} browse={q.jira_browse} /></span>}
                  {isHeld(x) && held.has(heldKey(x)) && <div data-held-by=""><span className="block text-xs text-muted-fg">Held by</span><HeldBy item={held.get(heldKey(x))} /></div>}
                </article>
              ))}
            </section>
          );
        })}
      </div>
      <p className="m-0 text-[12.5px] text-muted-fg" data-done=""><span className="text-done" aria-hidden="true">✓</span> {done} done</p>
    </div></Afresh>
  );
}

function Header({ q, readAt, name, view, setView, tab, setTab, narrowing, setNarrowing, results = null, go, routes, now, get, id, sup, off }) {
  const f = q.figures ?? {};
  const line = passLine({ ...(q.passes ?? {}), supervisor_off: off }, f.last_pass, now);
  const seg = (v, icon, label) => (
    <button type="button" aria-pressed={view === v} onClick={() => setView(v)} title={`${label} (v)`}
      className={`inline-flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-[12.5px] font-medium ${view === v ? 'bg-background shadow-sm ring-1 ring-border' : 'text-muted-fg hover:text-foreground'}`}>
      <Icon name={icon} size={14} />{label}
    </button>
  );
  const canStop = q.passes?.run_by === 'supervisor' && !off && sup.phase?.kind !== 'running';
  const passes = q.unread ? 'unread' : `${line.text} ${canStop}`;
  return (
    <header className="flex flex-col gap-3">
      <div className="flex items-center gap-x-4">
        <h1 key={`title ${name}`} className={`${TITLE} max-w-[60%] shrink-0 truncate`} title={`${name} · Queue`}>{name} · Queue</h1>
        {/* This line has the room the title leaves, whatever it says, and ends at the right: new words move
            their start, so they are drawn afresh, as the title and this line are when a batch's title is read. */}
        <p key={name} data-passes-line="" className="m-0 flex min-w-0 flex-1 items-center justify-end gap-2 text-xs text-muted-fg">
          <span key={passes} data-passes="" className="min-w-0 truncate" title={line.title ?? (q.unread ? undefined : line.text)}><span className={TEXT[line.tone]}>{q.unread ? '' : line.text.slice(0, 1)}</span>{q.unread ? <Hold pending={q.pending} className="w-48 h-4">—</Hold> : line.text.slice(1)}</span>
          {canStop && (
            <button type="button" onClick={sup.ask} className="shrink-0 rounded-sm text-muted-fg underline-offset-3 hover:text-foreground hover:underline">Turn off…</button>
          )}
        </p>
      </div>
      {sup.phase?.text && (
        <p role={sup.phase.kind === 'failed' ? 'alert' : 'status'} data-supervisor-note=""
          className={`m-0 text-[12.5px] ${sup.phase.kind === 'failed' ? 'text-fail' : 'text-muted-fg'}`}>{sup.phase.text}</p>
      )}
      <div className="flex min-h-8 items-center gap-2.5">
        <TextLink onClick={() => go('/repos')} className="shrink-0 text-[13px]"><span aria-hidden="true">← </span>All repos</TextLink>
        <span className="text-xs whitespace-nowrap text-muted-fg">{q.slug ? fullName(q.slug) : null}</span>
        {/* Last on the left, where its words move nothing: a narrow window cuts them, never its Try again. */}
        <ResourceStamp cut className="w-auto! max-w-none! min-w-0 shrink!" url={queueUrl(id)} />
        <span className="ml-auto flex shrink-0 gap-2">
          <button type="button" className={BTN} onClick={() => go(mapPath(id.split(':')[0]))}>Unblock map</button>
          {routes.workers && <button type="button" className={BTN} onClick={() => go('/workers')}>Workers</button>}
          {/* Unread, there is no repo to open, so the button's room is held and nothing can be pressed. */}
          {routes.inbox && (q.repo ? <button type="button" aria-label="Needs you, in the Inbox" className={BTN} onClick={() => go(inboxRepoPath(q.repo))}>Needs you</button>
            : q.unread && <span aria-hidden="true" data-held-button="" className={`${BTN} invisible`}>Needs you</span>)}
        </span>
      </div>
      <Summary data-counts="" unread={q.unread} pending={q.pending} items={countsOf(f, q.rows ?? [])} />
      <nav aria-label="Queue view" className="flex gap-6 border-b border-border">
        {[['all', 'All tickets'], ['root', 'By root']].map(([t, label]) => (
          <button key={t} type="button" data-place={`queue-${t}`} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}
            className={`-mb-px border-b-2 py-2.5 text-[13px] font-medium ${tab === t ? 'border-primary text-focus' : 'border-transparent text-muted-fg hover:text-foreground'}`}>{label}</button>
        ))}
      </nav>
      {tab === 'all' && <div className="flex min-h-8 flex-wrap items-start gap-2.5">
        <Search label="Find a ticket" value={narrowing.find} onChange={(find) => setNarrowing((n) => ({ ...n, find }))} />
        <select aria-label="Filter by status" value={narrowing.only} onChange={(e) => setNarrowing((n) => ({ ...n, only: e.target.value }))} className={`${FIELD} px-2.5 font-medium`}>
          <option value="">All</option>
          {OFFERED.map(({ id: g, label }) => <option key={g} value={g}>{label}</option>)}
        </select>
        <span className="inline-flex rounded-md bg-muted p-0.5" role="group" aria-label="View">{seg('list', 'list', 'List')}{seg('board', 'kanban', 'Board')}</span>
        <span className="ml-auto flex items-start gap-4">
          {/* Unread, the stepper's place is held as the count's is, so both fill in without moving what is beside them. */}
          {q.unread ? <Hold pending={q.pending} className={`h-8 ${WORKERS_ROOM}`} /> : q.controls && <Workers key={id} get={get} id={id} controls={q.controls} readAt={readAt} />}
          <span className="flex h-8 items-center"><Results n={results} /></span>
        </span>
      </div>}
    </header>
  );
}

const MOVED_FRESH_MS = 2000;
// How each Queue was left in this window, by id: { tab, view, narrowing, toggled, focus }, so one opened again
// is drawn as it was left.
const LEFT = place('queue');
const leave = (id, part) => LEFT.set(id, { ...LEFT.get(id), ...part });
// No search typed and every status shown.
const WIDE = { find: '', only: '' };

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
  // The repo's unblock map, which a named batch's Queue takes its own tickets from.
  const mapRead = useMap(get, slug, again), map = mapRead?.body?.at ? mapRead.body : null;
  const held = useMemo(() => heldBy(map), [map]);
  const drawn = useMemo(() => wordsOf(read?.body?.rows, held), [read?.body?.rows, held]);
  const [tab, setTab] = useState(() => LEFT.get(id)?.tab ?? 'all');
  useEffect(() => { leave(id, { tab }); }, [id, tab]);
  const [view, setView] = useState(() => LEFT.get(id)?.view ?? 'list');
  useEffect(() => { leave(id, { view }); }, [id, view]);
  const [narrowing, setNarrowing] = useState(() => LEFT.get(id)?.narrowing ?? WIDE);
  useEffect(() => { leave(id, { narrowing }); }, [id, narrowing]);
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
  // The row the pointer rests on, or focus lands on, has its ticket page and its PR preloaded (preload.js).
  const hover = useHoverPreload(get, snapshot);
  // What a supervisor write that took left it as, until the queue read again says otherwise.
  const [turned, setTurned] = useState(null);
  const readOff = q?.passes?.supervisor_off;
  useEffect(() => { setTurned(null); }, [readOff]);
  const sup = useSupervisor(get, q?.slug, q?.repo ?? name, q?.figures?.needs_you ?? 0, (on) => setTurned({ off: !on }));
  // With no rows to draw (none read yet, or the read refused), the header stands and only the rows'
  // place says why: a placeholder while pending, else a dash and the inline error with Try again.
  const error = read?.error ?? (q?.error ? `desk can't read ${name}'s queue: ${q.error}` : null);
  const head = { name, view, setView, tab, setTab, narrowing, setNarrowing, go, routes, now, get, id, sup };
  if (!q || q.error) return <div className={`${PAGE} gap-3.5`}>
    <Header {...head} q={{ figures: {}, passes: {}, unread: true, pending: !read }} />
    {error ? <Unanswered error={error} retry={() => readAgain(queueUrl(id))} /> : <Hold className="h-9 w-full" />}
  </div>;
  const open = (key) => go(ticketPath(q.repo, key));
  // A row's own ticket page, drawn only once the ticket route exists (§1.9).
  const page = routes.ticket ? open : null;
  const worker = routes.workers ? (key) => go(workerPath(q.repo, key)) : null;
  const known = new Set(q.rows.flatMap((x) => [x.key, ...(x.behind ?? []), ...(x.holders ?? [])]));
  const off = turned ? turned.off : !!readOff;
  const shown = { ...q, rows: placed(q.rows, mover.pending) };
  const narrow = !!(narrowing.find.trim() || narrowing.only);
  const rows = narrowed(shown.rows, narrowing, held);
  const body = { id, q: shown, rows, held, drawn, narrow, name, open, known, page, worker, mover, hover, get };
  return (
    <div className={`${PAGE} gap-3.5`}>
      <Header {...head} q={q} readAt={read.at} results={rows.length} off={off} />
      {sup.confirm}
      {mover.note && <p role="status" data-moved="" className="m-0 text-[13px]">{mover.note}</p>}
      {mover.alert && (
        <div role="alert" data-move-alert="" className="flex min-h-10 items-center gap-2.5 rounded-lg border border-fail-bd bg-fail-bg px-4 py-1.5 text-[13px]">
          <span className="text-fail" aria-hidden="true">▲</span><span>{mover.alert.text}</span>
          {mover.alert.again && <span className="ml-auto"><WriteButton variant="outline" onClick={mover.alert.again}>Try again</WriteButton></span>}
        </div>
      )}
      {off && (
        <div role="status" data-banner="supervisor-off" className="flex min-h-12 items-center gap-2.5 rounded-lg border border-needs-bd bg-needs-bg px-4 text-[13px]">
          <span className="text-needs"><Icon name="pause" size={14} /></span>
          <span className="font-medium">The supervisor is off for {name}, so nothing moves.</span>
          <WriteButton variant="outline" disabled={sup.phase?.kind === 'running'} onClick={sup.on}>Turn on</WriteButton>
          <span className="ml-auto text-[12.5px] text-muted-fg">Or run /desk-autopilot in a session.</span>
        </div>
      )}
      {(q.unreadable ?? []).map((text) => (
        <p key={text} role="alert" data-banner="unreadable" className="m-0 rounded-lg border border-fail-bd bg-fail-bg px-4 py-2.5 text-[13px]">
          <span className="text-fail" aria-hidden="true">▲</span> {text}
        </p>
      ))}
      {tab === 'root' ? (
        <ByRoot read={mapRead} get={get} slug={slug} batch={id.includes(':') ? id.slice(id.indexOf(':') + 1) : null} rows={q.rows} go={go} routes={routes}
          putOff={() => { setNarrowing({ find: '', only: 'putoff' }); setTab('all'); }} />
      ) : !q.rows.length ? (
        <p data-empty="" className="m-0 rounded-lg border border-border bg-card px-5 py-10 text-center text-[13px] text-muted-fg">
          {q.passes ? `No tickets in ${name}’s queue. New ones show here once a pass adds them.` : `${name} has no batch yet. Run /desk-autopilot in it to start one.`}
        </p>
      ) : !rows.length ? <NoMatches clear={() => setNarrowing(WIDE)} />
        : view === 'board' ? <Board {...body} /> : <List {...body} />}
    </div>
  );
}
