// The command palette (screen-spec §2.6): ⌘K, or the title bar's search, opens one place to jump to any
// ticket, PR or repo the snapshot holds, or to run a command. It offers only what exists: a ticket or
// PR is listed only once the ticket page is routed, a repo only once Repos is, and the Go to commands
// are the screens `routes` holds.
import { useEffect, useMemo, useRef, useState } from 'react';
import { keep, kept } from './kept.js';
import { Icon } from './icons.jsx';
import { Kbd } from './frame.jsx';
import { shownScreens, ticketAt, ticketPath } from './routes.js';
import { stateOf, TEXT } from './ticket.jsx';

export const PLACEHOLDER = 'Type a ticket, PR, repo or command';
export const noMatch = (q) => `No ticket, PR or command matches "${q}". Keys look like DS-563 or #3113.`;
const RECENT = 'desk:recent';
const RECENT_MAX = 5;
const NEEDS_MAX = 3;
const GROUP_MAX = 8;

// Every ticket, PR and repo in the snapshot as a row the palette lists:
// { id, kind, repo, key?, row?, pr?, open: its path in Desk, url: where ⌘Enter opens it, or null }.
function indexOf(snapshot, routes) {
  const repos = (snapshot?.repos ?? []).filter((r) => !r.error);
  const tickets = [], prs = [];
  if (routes.ticket) {
    for (const r of repos) {
      for (const row of snapshot?.tickets?.[r.slug] ?? []) {
        const page = ticketPath(r.name, row.key);
        tickets.push({ id: `t ${r.slug} ${row.key}`, kind: 'ticket', repo: r, key: row.key, row, open: page, url: r.jira_browse ? `${r.jira_browse}${row.key}` : null });
        if (row.pr != null) {
          prs.push({ id: `p ${r.slug} ${row.pr} ${row.key}`, kind: 'pr', repo: r, key: row.key, pr: row.pr, open: `${page}/pr`, url: row.pr_url ?? null });
        }
      }
    }
  }
  // Each repo's Queue, then each named batch's, so a repo's batches never push another repo off the list.
  const queues = [...repos, ...repos.flatMap((r) => r.batches ?? [])];
  const listed = routes.repos ? queues.map((r) => ({ id: `r ${r.id}`, kind: 'repo', repo: r, open: `/repos/${r.id}`, url: null })) : [];
  return { tickets, prs, repos: listed };
}

// A Go to command for each sidebar screen that is routed, with its shortcut.
const commandsFor = (routes) => shownScreens(routes)
  .map((s) => ({ id: `c ${s.id}`, kind: 'command', text: `Go to ${s.label}`, hint: `⌘${s.key}`, open: s.path, url: null }));

// How well `q` matches one of `fields`: 0 exactly, 1 at the start, 2 anywhere, 3 not at all.
const rank = (fields, q) => Math.min(...fields.map((f) => { const t = f.toLowerCase(); return t === q ? 0 : t.startsWith(q) ? 1 : t.includes(q) ? 2 : 3; }));
function ranked(rows, fields, q) {
  return rows.map((row) => [row, rank(fields(row), q)]).filter(([, n]) => n < 3).sort((a, b) => a[1] - b[1]).slice(0, GROUP_MAX).map(([row]) => row);
}

// The groups the palette lists for `query`, each { label, rows, empty? }. An empty query always lists
// Recent, Needs you and Commands, each with its `empty` line when it has no rows; a query leaves out the
// groups with no rows, and `>` keeps to commands.
function resultsFor(query, { index, commands, recent }) {
  const q = query.trim().toLowerCase();
  const some = (groups) => groups.filter((g) => g.rows.length);
  if (!q) {
    return [{ label: 'Recent', rows: recent, empty: 'No ticket pages opened yet.' },
      { label: 'Needs you', rows: index.tickets.filter((t) => t.row.group === 'needs').slice(0, NEEDS_MAX), empty: 'Nothing needs you.' },
      { label: 'Commands', rows: commands, empty: 'No screens to go to yet.' }];
  }
  if (q.startsWith('>')) {
    const c = q.slice(1).trim();
    return some([{ label: 'Commands', rows: c ? ranked(commands, (x) => [x.text], c) : commands }]);
  }
  return some([
    { label: 'Tickets', rows: ranked(index.tickets, (t) => [t.key], q) },
    { label: 'Pull requests', rows: ranked(index.prs, (p) => [`#${p.pr}`, p.key], q) },
    { label: 'Repos', rows: ranked(index.repos, (r) => [r.repo.name], q) },
    { label: 'Commands', rows: ranked(commands, (c) => [c.text], q) },
  ]);
}

const readRecent = () => {
  try { const v = JSON.parse(kept('localStorage', RECENT) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
};

// The last RECENT_MAX ticket pages opened, newest first, as { repo, key }, kept across reloads.
export function useRecent(path) {
  const [list, setList] = useState(readRecent);
  useEffect(() => {
    const at = ticketAt(path);
    if (!at) return;
    const x = { repo: at.repo, key: at.key };
    setList((was) => (was[0]?.repo === x.repo && was[0]?.key === x.key ? was
      : [x, ...was.filter((y) => y.repo !== x.repo || y.key !== x.key)].slice(0, RECENT_MAX)));
  }, [path]);
  useEffect(() => {
    keep('localStorage', RECENT, JSON.stringify(list));
  }, [list]);
  return list;
}

function repoFigures(r) {
  return [r.needs_you > 0 && <span key="n" className="text-needs">◆ {r.needs_you}</span>, r.waiting > 0 && `${r.waiting} waiting`]
    .filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]));
}

function RowBody({ row }) {
  const where = <span className="shrink-0 text-xs text-muted-fg">{row.repo?.name}</span>;
  if (row.kind === 'ticket') {
    const [glyph, word, tone] = stateOf(row.row);
    return (
      <>
        <span aria-hidden="true" className={`w-3.5 shrink-0 text-center font-semibold ${TEXT[tone]}`}>{glyph}</span>
        <span className="shrink-0 font-mono font-medium">{row.key}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted-fg">{word}</span>
        {where}
      </>
    );
  }
  if (row.kind === 'pr') {
    return (
      <>
        <span className="text-muted-fg"><Icon name="git-pull-request" /></span>
        <span className="shrink-0 font-mono font-medium">#{row.pr}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-muted-fg">{row.key}</span>
        {where}
      </>
    );
  }
  if (row.kind === 'repo') {
    return (
      <>
        <span className="text-muted-fg"><Icon name="folder-git-2" /></span>
        <span className="shrink-0 font-medium">{row.repo.name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-fg tabular-nums">{repoFigures(row.repo)}</span>
      </>
    );
  }
  return <><span className="min-w-0 flex-1 truncate">{row.text}</span>{row.hint && <Kbd>{row.hint}</Kbd>}</>;
}

function Panel({ snapshot, routes, go, recent, close }) {
  const [query, setQuery] = useState('');
  // The row picked, as its group and id, so a live update that moves rows keeps it; the first row while it
  // is not listed. The group tells apart a ticket listed twice, in Recent and in Needs you.
  const [picked, setPicked] = useState(null);
  const index = useMemo(() => indexOf(snapshot, routes), [snapshot, routes]);
  const commands = useMemo(() => commandsFor(routes), [routes]);
  const recentRows = useMemo(() => recent.map((x) => index.tickets.find((t) => t.repo.name === x.repo && t.key === x.key)).filter(Boolean), [recent, index]);
  const groups = useMemo(() => resultsFor(query, { index, commands, recent: recentRows }), [query, index, commands, recentRows]);
  const flat = groups.flatMap((g) => g.rows);
  const starts = groups.reduce((acc, g, i) => [...acc, i ? acc[i - 1] + groups[i - 1].rows.length : 0], []);
  // Where Tab can land: the first row of each group that has one.
  const stops = starts.filter((s, i) => groups[i].rows.length);
  const sels = groups.flatMap((g) => g.rows.map((r) => `${g.label} ${r.id}`));
  const at = Math.max(0, sels.indexOf(picked));
  const setAt = (n) => setPicked(sels[n] ?? null);
  const list = useRef(null);
  const field = useRef(null);

  // Focus goes back to what had it once the palette closes. The input takes focus only after that is
  // read: autoFocus would take it first.
  useEffect(() => { const was = document.activeElement; field.current?.focus(); return () => was?.focus?.(); }, []);
  useEffect(() => { list.current?.querySelector?.('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [at]);

  const run = (row, outside) => {
    if (outside) {
      if (!row.url) return;
      window.desk?.openExternal?.(row.url);
    } else go(row.open);
    close();
  };
  const onKey = (e) => {
    const n = flat.length;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (n) setAt((at + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (n) setAt((at - 1 + n) % n); }
    else if (e.key === 'Enter') { e.preventDefault(); if (flat[at]) run(flat[at], e.metaKey); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      if (!n) return;
      const g = stops.findLastIndex((s) => s <= at);
      setAt(stops[(g + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]);
    }
  };

  return (
    <div className="fixed inset-0 z-50">
      <div aria-hidden="true" className="absolute inset-0 bg-overlay" onMouseDown={close} />
      <div role="dialog" aria-modal="true" aria-label="Command palette"
        className="absolute top-30 left-1/2 flex h-120 w-160 max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-[10px] border border-border bg-popover text-foreground shadow-lg">
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-3.5 text-sm">
          <span className="text-muted-fg"><Icon name="search" /></span>
          <input ref={field} role="combobox" aria-expanded={flat.length > 0} aria-controls="palette-list" aria-autocomplete="list" aria-label={PLACEHOLDER}
            aria-activedescendant={flat.length ? `palette-${at}` : undefined} placeholder={PLACEHOLDER} value={query}
            onChange={(e) => { setQuery(e.target.value); setPicked(null); }} onKeyDown={onKey} spellCheck={false}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-fg focus-visible:outline-none" />
          <Kbd>esc</Kbd>
        </div>
        {groups.length ? (
          <div id="palette-list" ref={list} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto">
            {groups.map((g, gi) => (
              <div key={g.label} role="group" aria-labelledby={`palette-g${gi}`} className={`p-1.5 ${gi ? 'pt-0' : ''}`}>
                <div id={`palette-g${gi}`} role="presentation" className="px-2 pt-2 pb-1 text-xs font-medium text-muted-fg">{g.label}</div>
                {!g.rows.length && <div role="presentation" className="px-2 pb-1.5 text-[13px] text-muted-fg">{g.empty}</div>}
                {g.rows.map((row, i) => {
                  const n = starts[gi] + i;
                  return (
                    <div key={row.id} id={`palette-${n}`} role="option" aria-selected={n === at} data-row={row.kind}
                      onMouseMove={() => { if (n !== at) setAt(n); }} onMouseDown={(e) => e.preventDefault()} onClick={(e) => run(row, e.metaKey)}
                      className={`flex h-9 cursor-default items-center gap-2.5 rounded-md px-2 text-[13.5px] ${n === at ? 'bg-muted' : ''}`}>
                      <RowBody row={row} />
                      {n === at && row.kind !== 'command' && <Kbd>⏎</Kbd>}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        ) : (
          <p role="status" className="m-0 flex-1 px-6 py-10 text-center text-[13px] text-muted-fg">{noMatch(query.trim())}</p>
        )}
        <div className="flex h-10 shrink-0 items-center gap-3.5 border-t border-border px-3.5 text-xs text-muted-fg">
          <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> move</span>
          <span><Kbd>⏎</Kbd> open in Desk</span>
          <span><Kbd>⌘⏎</Kbd> open in Jira or GitHub</span>
          <span><Kbd>&gt;</Kbd> commands only</span>
        </div>
      </div>
    </div>
  );
}

// ⌘K opens and closes it wherever the frame shows; `open` and `setOpen` are its state, held by the
// frame's owner so the title bar's search opens it too.
export function Palette({ open, setOpen, snapshot, routes, go, recent }) {
  useEffect(() => {
    const key = (e) => {
      if (!e.metaKey || e.altKey || e.ctrlKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [setOpen]);
  return open ? <Panel snapshot={snapshot} routes={routes} go={go} recent={recent} close={() => setOpen(false)} /> : null;
}
