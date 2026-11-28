// One repo's or named batch's Queue (screen-spec §5), at /repos/<id>: the header with its counts and who
// runs the passes, then every ticket grouped as Needs you, Running, Merging, Ready, Waiting, Put off and
// Done, as a list or (v) a board. Read only. The rows come from the server's queue read (desk-ui.mjs
// GET /api/repos/<id>, desk-q-model.mjs queuePageJson), so what each needs, starts and ships is desk-q's.
import { useEffect, useState } from 'react';
import { Icon } from './icons.jsx';
import { TicketLink } from './frame.jsx';
import { queueName, ticketPath } from './routes.js';
import { STATE, TEXT } from './ticket.jsx';
import { clock } from './system.jsx';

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

// What the server says at `url`, read again whenever `at` (the snapshot's time) moves: { body } once it
// answers, { error } when it refuses or does not answer, null before the first answer.
export function useRead(get, url, at) {
  const [read, setRead] = useState(null);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await get(url);
        const body = await r.json();
        if (live) setRead(r.ok ? { url, body } : { url, error: body?.error?.message ?? "desk can't read this." });
      } catch { if (live) setRead((was) => (was?.url === url ? was : { url, error: "The server didn't answer." })); }
    })();
    return () => { live = false; };
  }, [get, url, at]);
  return read?.url === url ? read : null;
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

// desk-q's WHAT IT NEEDS for a row, every key the queue knows a link to its page. A ready ticket held on
// a shared file says "(collides)", as the canvas does, where desk-q says "(shared files)".
function Need({ x, known, open, browse }) {
  const text = x.holders?.length ? x.need.replace('(shared files)', '(collides)') : x.need;
  return text.split(KEY).map((part, i) => {
    if (part === '(collides)') {
      return <span key={i} title={`${x.key} and ${x.holders.join(', ')} change the same files, so they don't run at the same time.`}
        className="underline decoration-dotted underline-offset-3">{part}</span>;
    }
    if (i % 2 && known.has(part)) return <span key={i} onClick={stopping}><TicketLink ticket={part} browse={browse} open={() => open(part)} /></span>;
    return part;
  });
}

const stopping = (e) => e.stopPropagation();

function State({ x }) {
  const [glyph, word, tone] = STATE[x.state] ?? STATE[x.group] ?? ['·', x.state, 'wait'];
  return <span className={`whitespace-nowrap font-medium ${TEXT[tone]}`} data-state={x.state}><span aria-hidden="true">{glyph}</span> {word}</span>;
}

// The groups in the list's order: id, heading, the state whose glyph and colour it takes, and what an empty one says.
const GROUPS = (name) => [
  ['needs', 'Needs you', 'needs', 'Nothing needs you here.'],
  ['running', 'Running', 'running', `No worker on ${name} right now.`],
  ['merging', 'Merging', 'merging', null],
  ['ready', 'Ready', 'ready', 'Nothing ready. Waiting tickets start as their blockers finish.'],
  ['waiting', 'Waiting', 'waiting', null],
  ['put_off', 'Put off', 'needs', null],
  ['done', 'Done', 'done', null],
];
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

function List({ q, name, open, known }) {
  const [toggled, setToggled] = useState({});
  const by = (g) => q.rows.filter((x) => x.group === g);
  const shutAt = (g, n) => toggled[g] ?? (g === 'done' || (g === 'waiting' && n > WAITING_SHOWN));
  const noSlot = q.figures?.workers?.ready_no_slot ?? 0;
  const row = (x) => (
    <tr key={x.key} data-row={x.key} onClick={() => open(x.key)} className="cursor-pointer border-b border-faint align-top hover:bg-muted">
      <td className="w-10 px-2 py-2 text-right font-mono text-xs text-muted-fg tabular-nums">{x.pos ?? '–'}</td>
      <td className="px-3 py-2 whitespace-nowrap" onClick={stopping}><TicketLink ticket={x.key} browse={q.jira_browse} open={() => open(x.key)} /></td>
      <td className="px-3 py-2"><State x={x} /></td>
      <td className="max-w-[44ch] px-3 py-2" data-need=""><Need x={x} known={known} open={open} browse={q.jira_browse} /></td>
      <td className="px-3 py-2 whitespace-nowrap tabular-nums">{x.starts}</td>
      <td className="px-3 py-2 whitespace-nowrap tabular-nums">{x.ships}</td>
      <td className="max-w-0 truncate px-3 py-2 text-muted-fg" title={x.title ?? ''}>{x.title ?? ''}</td>
    </tr>
  );
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead className="sticky top-0 z-10 bg-background">
        <tr className="border-b border-border text-left text-xs text-muted-fg">
          {COLS.map((c) => <th key={c} scope="col" className={`px-3 py-2 font-medium ${c === '#' ? 'w-10 px-2 text-right' : ''} ${c === 'Title' ? 'w-[34%]' : ''}`}>{c}</th>)}
        </tr>
      </thead>
      {GROUPS(name).map(([id, label, state, empty]) => {
        const rows = by(id);
        if (id === 'put_off' && !rows.length) return null;
        const shut = shutAt(id, rows.length) && rows.length > 0;
        return <Group key={id} id={id} label={label} state={state} empty={empty} rows={rows} shut={shut} row={row}
          extra={id === 'ready' && noSlot > 0 ? `${noSlot} with no free slot` : null}
          toggle={() => setToggled((t) => ({ ...t, [id]: !shut }))} />;
      })}
    </table>
  );
}

function Board({ q, open, known }) {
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
              {rows.map((x) => (
                <article key={x.key} onClick={() => open(x.key)} className="flex cursor-pointer flex-col gap-1.5 rounded-md border border-border bg-card px-3 py-2.5 text-[12.5px] hover:border-ring">
                  <span className="flex items-center gap-2" onClick={stopping}>
                    <TicketLink ticket={x.key} browse={q.jira_browse} open={() => open(x.key)} />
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

function Header({ q, name, view, setView, go, now }) {
  const f = q.figures ?? {};
  const line = passLine(q.passes ?? {}, f.last_pass, now);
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
            <span className="text-[13px] text-muted-fg">{q.slug?.replace('__', '/')}</span>
          </div>
          <p className="m-0 flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] tabular-nums" data-counts="">
            {counts.map(([s, text]) => <span key={s} className={TEXT[STATE[s][2]]}><span aria-hidden="true">{STATE[s][0]}</span> <span className="text-foreground">{text}</span></span>)}
          </p>
        </div>
        <span className="ml-auto inline-flex rounded-md bg-muted p-0.5" role="group" aria-label="View">{seg('list', 'list', 'List')}{seg('board', 'kanban', 'Board')}</span>
      </div>
      <p className="m-0 text-[12.5px] text-muted-fg" data-passes="" title={line.title ?? undefined}>
        <span className={TEXT[line.tone]}>{line.text.slice(0, 1)}</span>{line.text.slice(1)}
      </p>
    </header>
  );
}

// /repos/<id>: <id> is the snapshot's repos[].id, or a named batch's <slug>:<batch>.
export function Queue({ path, go, snapshot, get = (u, o) => fetch(u, o), now = Date.now() }) {
  const raw = path.slice('/repos/'.length);
  let id = raw;
  try { id = decodeURIComponent(raw); } catch { /* keep it as it came */ }
  const read = useRead(get, `/api/repos/${encodeURIComponent(id)}`, snapshot?.at);
  const [view, setView] = useState('list');
  useEffect(() => {
    const key = (e) => {
      if (e.key !== 'v' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const t = e.target;
      if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      setView((v) => (v === 'list' ? 'board' : 'list'));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const q = read?.body;
  const name = q?.name ?? queueName(raw);
  if (!read) return <p className="p-5 text-sm text-muted-fg">Reading {name}'s queue…</p>;
  if (read.error) return <p role="alert" className="p-5 text-sm">{read.error}</p>;
  if (q.error) return <p role="alert" className="p-5 text-sm">desk can't read {name}'s queue: {q.error}</p>;
  const open = (key) => go(ticketPath(q.repo, key));
  const known = new Set(q.rows.flatMap((x) => [x.key, ...(x.behind ?? []), ...(x.holders ?? [])]));
  return (
    <div className="flex min-h-full flex-col">
      <Header q={q} name={name} view={view} setView={setView} go={go} now={now} />
      {q.passes?.supervisor_off && (
        <div role="status" data-banner="supervisor-off" className="flex min-h-12 items-center gap-2.5 border-b border-b-needs-bd bg-needs-bg px-5 text-[13px]">
          <span className="text-needs"><Icon name="pause" size={14} /></span>
          <span className="font-medium">The supervisor is off for {name}, so nothing moves.</span>
          <span className="ml-auto text-[12.5px] text-muted-fg">Or run /desk-autopilot in a session.</span>
        </div>
      )}
      {view === 'board' ? <Board q={q} open={open} known={known} /> : <List q={q} name={name} open={open} known={known} />}
    </div>
  );
}
