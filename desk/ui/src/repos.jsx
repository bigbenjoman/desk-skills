// The Repos screen (screen-spec §4), at /repos: one row per repo with desk-q's home figures, each named
// batch under its repo, and any repo whose setup was never finished. Read only. A row opens its Queue
// (/repos/<id>, queue.jsx), and a repo's Needs-you cell the Inbox filtered to that repo. The rows come from the server's home read (desk-ui.mjs GET /api/repos), the
// live snapshot's until it answers. Under the table, merge time by stage and time parked by cause, each a
// fold closed on its headline (GET /api/levers/ops).
import { useId } from 'react';
import { ResourceStamp } from './loading.jsx';
import { fullName, TicketLink } from './frame.jsx';
import { useMoved, useRead } from './connection.jsx';
import { inboxRepoPath, ticketPath } from './routes.js';
import { useHoverPreload } from './preload.js';
import { Queue, passLine } from './queue.jsx';
import { TEXT } from './ticket.jsx';

const DASH = <span className="text-muted-fg">–</span>;
const COLS = [['Repo'], ['Last pass'], ['Run', 'r'], ['Ready', 'r'], ['Merging', 'r'], ['Wait', 'r'], ['Needs you'], ['Done', 'r'], ['All done by'], ['Workers']];

// Most needs-you first, then most running; a repo desk can't read goes last.
export const sortRepos = (repos) => [...repos].sort((a, b) => (!!a.error - !!b.error) || (b.needs_you ?? 0) - (a.needs_you ?? 0) || (b.running ?? 0) - (a.running ?? 0));

// What holds a repo's ready tickets with no free slot, said whole: the tickets they collide with, else the worker count.
function SlotCard({ r, id, open }) {
  const holders = r.no_slot_holders ?? [];
  const w = r.workers;
  return (
    <div id={id} role="tooltip" data-slot-card=""
      className="invisible absolute top-full right-0 z-20 mt-1.5 w-80 rounded-lg border border-border bg-popover p-3 text-left text-[12.5px] leading-[18px] font-normal whitespace-normal text-foreground opacity-0 shadow-lg group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
      <p className="m-0 mb-1 font-semibold">{w.ready_no_place} ready, no free slot</p>
      {holders.length ? holders.slice(0, 3).map((h) => (
        <p key={h.key} className="m-0 mt-1">
          <TicketLink ticket={h.key} browse={r.jira_browse} open={() => open(h.key)} /> {h.state === 'running' ? 'is running and ' : ''}collides with {h.ready} ready ticket{h.ready === 1 ? '' : 's'}, so they wait for it.
          {' '}Raising workers won’t help until {h.key} finishes.
        </p>
      )) : <p className="m-0">They wait for a free worker: {w.running} of {w.allowed ?? w.cap} are running. More start as workers finish, or when the count is raised.</p>}
    </div>
  );
}

function Workers({ r, open }) {
  const id = useId();
  const w = r.workers;
  if (!w) return DASH;
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <span className="tabular-nums">{w.running} of {w.allowed ?? w.cap}</span>
      {w.ready_no_place > 0 && (
        <span className="group relative" onClick={(e) => e.stopPropagation()}>
          <button type="button" aria-describedby={id} data-callout=""
            className="inline-flex h-[22px] items-center rounded-full border border-needs-bd px-2 text-xs font-medium text-needs">
            {w.ready_no_place} ready, no free slot
          </button>
          <SlotCard r={r} id={id} open={open} />
        </span>
      )}
    </span>
  );
}

function LastPass({ r }) {
  const line = passLine({ supervisor_off: r.supervisor_off, live: r.live, run_by: r.run_by, last: r.last_pass_at }, r.last_pass);
  // A live supervisor reads desk-q's own words; a session or a stopped supervisor reads the line.
  const text = r.live && !r.supervisor_off && r.run_by !== 'session' ? r.last_pass : line.text;
  return (
    <span className="whitespace-nowrap" title={line.title ?? undefined}>
      <span className={TEXT[line.tone]}>{text.slice(0, 1)}</span>{text.slice(1)}
    </span>
  );
}

function RepoRow({ r, go, routes }) {
  const openTicket = (key) => go(ticketPath(r.name, key));
  const open = () => go(`/repos/${r.id}`);
  // The Needs-you cell opens the Inbox filtered to this repo, rather than the row's Queue.
  const inbox = r.needs_you > 0 && routes?.inbox ? (e) => { e.stopPropagation(); go(inboxRepoPath(r.name)); } : null;
  if (r.error) {
    return (
      <tr data-repo={r.id} className="border-b border-faint">
        <td className="px-3 py-2 font-medium">{fullName(r.slug)}</td>
        <td colSpan={COLS.length - 1} className="px-3 py-2 text-fail">✕ desk can't read this repo: {r.error}</td>
      </tr>
    );
  }
  return (
    <tr data-repo={r.id} data-preload={`/repos/${r.id}`} onClick={open} className={`cursor-pointer border-b border-faint hover:bg-muted ${r.supervisor_off ? 'text-muted-fg' : ''}`} data-muted={r.supervisor_off ? '' : undefined}>
      <td className="px-3 py-2"><button type="button" onClick={(e) => { e.stopPropagation(); open(); }} className={`rounded-sm text-left hover:underline ${r.supervisor_off ? '' : 'font-medium'}`}>{fullName(r.slug)}</button></td>
      <td className="px-3 py-2" data-cell="last-pass"><LastPass r={r} /></td>
      <td className="px-3 py-2 text-right tabular-nums">{r.running}</td>
      <td className="px-3 py-2 text-right tabular-nums">{r.ready}</td>
      <td className="px-3 py-2 text-right tabular-nums">{r.merging}</td>
      <td className="px-3 py-2 text-right tabular-nums">{r.waiting}</td>
      <td className="px-3 py-2 whitespace-nowrap" data-cell="needs" onClick={inbox ?? undefined}>
        {inbox ? <button type="button" title={`Open ${r.name}'s items in the Inbox`} className="rounded-sm font-medium text-needs hover:underline">◆ {r.needs_you}</button>
          : r.needs_you > 0 ? <span className="font-medium text-needs">◆ {r.needs_you}</span> : DASH}
        {r.put_off > 0 && <span className="ml-1.5 text-xs text-muted-fg">+{r.put_off} put off</span>}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{r.done}</td>
      <td className="px-3 py-2 whitespace-nowrap">{r.all_done_by}</td>
      <td className="px-3 py-2" data-cell="workers"><Workers r={r} open={openTicket} /></td>
    </tr>
  );
}

// A named batch, indented under its repo: home counts only its running and needs-you tickets.
function BatchRow({ b, go }) {
  const open = () => go(`/repos/${b.id}`);
  return (
    <tr data-repo={b.id} data-under="" data-preload={`/repos/${b.id}`} onClick={open} className="cursor-pointer border-b border-faint text-muted-fg hover:bg-muted">
      <td className="py-2 pr-3 pl-8"><button type="button" onClick={(e) => { e.stopPropagation(); open(); }} className="rounded-sm text-left hover:underline">{b.name}</button></td>
      <td className="px-3 py-2">batch</td>
      <td className="px-3 py-2 text-right tabular-nums">{b.running}</td>
      <td className="px-3 py-2 text-right">{DASH}</td><td className="px-3 py-2 text-right">{DASH}</td><td className="px-3 py-2 text-right">{DASH}</td>
      <td className="px-3 py-2">{b.needs_you > 0 ? <span className="font-medium text-needs">◆ {b.needs_you}</span> : DASH}</td>
      <td className="px-3 py-2 text-right">{DASH}</td><td className="px-3 py-2">{DASH}</td><td className="px-3 py-2">{DASH}</td>
    </tr>
  );
}

function Stat({ label, glyph, tone, value, sub }) {
  return (
    <div className="flex min-w-40 flex-col gap-0.5 rounded-lg border border-border bg-card px-4 py-3">
      <span className="text-xs font-medium text-muted-fg">{label}</span>
      <span className="text-2xl font-semibold tracking-tight tabular-nums"><span className={`mr-1.5 text-base ${TEXT[tone]}`} aria-hidden="true">{glyph}</span>{value}</span>
      {sub && <span className="text-xs text-muted-fg">{sub}</span>}
    </div>
  );
}

// A fold that opens on its summary (board 8): closed on load with its headline, "Show" or "Hide" at its end.
function Fold({ title, line, id, children }) {
  return (
    <details className="group rounded-lg border border-border bg-card" data-fold={id}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-3 hover:bg-subtle [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-muted-fg transition-transform group-open:rotate-90">›</span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-semibold">{title}</span>
          <span className="text-[13px] text-muted-fg" data-line="">{line}</span>
        </span>
        <span className="ml-auto text-[13px] font-medium text-muted-fg"><span className="group-open:hidden">Show</span><span className="hidden group-open:inline">Hide</span></span>
      </summary>
      <div className="border-t border-border">{children}</div>
    </details>
  );
}

const TH = 'h-9 px-4 text-xs font-medium text-muted-fg';
// Merge time by stage and time parked by cause, moved here from the Levers page (board 8): GET /api/levers/ops,
// read again with each new Levers build.
export function MergeAndParking({ snapshot, get }) {
  const read = useRead(get, '/api/levers/ops', snapshot?.levers?.built?.as_of, "desk can't read merge time and parking.");
  const ops = read?.body;
  if (read?.error) return <p className="m-0 text-[13px] text-muted-fg" data-ops-error="">Merge time and parking: {read.error}</p>;
  if (!ops || (!ops.merge && !ops.parked)) return null;
  const { merge, parked } = ops;
  return (
    <section aria-labelledby="mp-h" className="flex flex-col gap-3">
      <h2 id="mp-h" className="m-0 flex items-baseline gap-3 text-[15px] font-semibold">Merge time and parking<span className="text-[13px] font-normal text-muted-fg">all repos</span></h2>
      {merge && (
        <Fold id="merge" title="Merge time by stage" line={merge.line}>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr className="border-b border-border"><th scope="col" className={`${TH} text-left`}>Repo</th><th scope="col" className={`${TH} text-right`}>Merged PRs</th>
              {merge.stages.map((s) => <th key={s.key} scope="col" className={`${TH} text-right`}>{s.label}</th>)}</tr></thead>
            <tbody>
              {merge.rows.map((r) => (
                <tr key={r.repo} className="border-b border-border" data-repo={r.repo}>
                  <th scope="row" className="px-4 py-2.5 text-left font-medium">{r.repo}</th>
                  <td className="px-4 py-2.5 text-right tabular-nums">{r.prs}</td>
                  {r.cells.map((c, i) => <td key={merge.stages[i].key} className="px-4 py-2.5 text-right tabular-nums">{c ? <>{c.median}<span className="text-muted-fg"> · {c.p75}</span></> : <span className="text-muted-fg">—</span>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="m-0 px-4 py-3 text-xs text-muted-fg">{merge.note}</p>
        </Fold>
      )}
      {parked && (
        <Fold id="parked" title="Time parked by cause" line={parked.line}>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr className="border-b border-border"><th scope="col" className={`${TH} text-left`}>Cause</th><th scope="col" className={`${TH} text-right`}>Hours</th><th scope="col" className={`${TH} text-right`}>Tickets</th></tr></thead>
            {parked.weeks.map((w) => (
              <tbody key={w.repo} data-repo={w.repo}>
                <tr className="border-b border-border bg-subtle"><th colSpan={3} scope="rowgroup" className="h-8 px-4 text-left font-semibold">{w.head}</th></tr>
                {w.groups.flatMap((g) => [
                  ...(g.label ? [<tr key={g.label} className="border-b border-border"><th colSpan={3} scope="rowgroup" className="px-4 py-2 text-left text-xs font-medium text-muted-fg">{g.label}</th></tr>] : []),
                  ...(g.rows.length ? g.rows.map((c) => (
                    <tr key={`${g.label} ${c.cause}`} className="border-b border-border"><td className="px-4 py-2">{c.cause}</td><td className="px-4 py-2 text-right tabular-nums">{c.hours}</td><td className="px-4 py-2 text-right tabular-nums">{c.tickets}</td></tr>
                  )) : [<tr key={`${g.label} none`} className="border-b border-border"><td colSpan={3} className="px-4 py-2 text-muted-fg">{g.empty}</td></tr>]),
                ])}
              </tbody>
            ))}
          </table>
        </Fold>
      )}
    </section>
  );
}

export function Repos({ go, snapshot, routes = {}, get = (u, o) => fetch(u, o) }) {
  // Read again when a repo's summary changes (one `repo` event) or the repos with no batch do, never for
  // a `tickets` event or the machine-wide figures.
  const again = useMoved(snapshot?.repos, JSON.stringify(snapshot?.no_batch ?? null));
  const read = useRead(get, '/api/repos', again);
  const home = read?.body ?? null;
  const repos = sortRepos(home?.repos ?? snapshot?.repos ?? []);
  const notSetUp = home?.not_set_up ?? [];
  const idle = (home?.no_batch ?? snapshot?.no_batch ?? []).filter((n) => !repos.some((r) => r.name === n));
  const sum = (k) => repos.reduce((a, r) => a + (r[k] ?? 0), 0);
  const noSlot = repos.reduce((a, r) => a + (r.workers?.ready_no_place ?? 0), 0);
  const m = snapshot?.machine;
  const n = repos.length + idle.length + notSetUp.length;
  // The row the pointer rests on, or focus lands on, has its Queue preloaded (preload.js).
  const hover = useHoverPreload(get, snapshot);
  return (
    <div className="flex min-h-full flex-col">
      <header className="flex items-baseline gap-3 border-b border-border px-5 pt-4 pb-3">
        <h1 className="m-0 text-xl font-semibold tracking-tight">Repos</h1><ResourceStamp url="/api/repos" />
        <span className="text-[13px] text-muted-fg">{n} repo{n === 1 ? '' : 's'}</span>
      </header>
      <div className="flex flex-col gap-5 p-5">
        <div className="flex flex-wrap gap-3">
          <Stat label="Need you" glyph="◆" tone="needs" value={snapshot?.needs_you?.count ?? sum('needs_you')} sub={null} />
          <Stat label="Running" glyph="●" tone="run" value={sum('running')} sub={m ? [m.cap != null && `cap ${m.cap}`, m.room != null && `room for ${m.room} more`].filter(Boolean).join(' · ') : null} />
          <Stat label="Ready" glyph="○" tone="ready" value={sum('ready')} sub={noSlot ? `${noSlot} with no free slot` : null} />
          <Stat label="Done" glyph="✓" tone="done" value={sum('done')} sub={null} />
        </div>
        {read?.error && <p role="alert" className="m-0 rounded-md border border-fail-bd bg-fail-bg px-3 py-2 text-[13px]">{read.error} The table shows the last snapshot.</p>}
        <div className="rounded-lg border border-border bg-card">
          <table className="w-full border-collapse text-[12.5px]" {...hover}>
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-fg">
                {COLS.map(([c, r]) => <th key={c} scope="col" className={`px-3 py-2 font-medium ${r ? 'text-right' : ''}`}>{c}{c === 'Needs you' ? ' ↓' : ''}</th>)}
              </tr>
            </thead>
            <tbody>
              {repos.flatMap((r) => [<RepoRow key={r.id} r={r} go={go} routes={routes} />, ...(r.error ? [] : (r.batches ?? []).map((b) => <BatchRow key={b.id} b={b} go={go} />))])}
              {idle.map((name) => (
                <tr key={`idle ${name}`} data-repo={name} className="border-b border-faint text-muted-fg">
                  <td className="px-3 py-2">{name}</td><td colSpan={COLS.length - 1} className="px-3 py-2">no batch yet</td>
                </tr>
              ))}
              {notSetUp.map((x) => (
                <tr key={`unset ${x.slug}`} data-repo={x.slug} className="border-b border-faint text-muted-fg">
                  <td className="px-3 py-2">{fullName(x.slug)}</td>
                  <td className="px-3 py-2" data-cell="last-pass" title="Its desk config is missing. Run /desk-setup in it to finish.">◌ not set up</td>
                  <td colSpan={COLS.length - 2} />
                </tr>
              ))}
              {n === 0 && <tr><td colSpan={COLS.length} className="px-3 py-4 text-center text-muted-fg">No repos set up yet. Run /desk-setup in a repo to add it.</td></tr>}
            </tbody>
          </table>
        </div>
        <MergeAndParking snapshot={snapshot} get={get} />
      </div>
    </div>
  );
}

// /repos is the table, /repos/<id> one repo's Queue.
export function ReposRoute(props) {
  return props.path === '/repos' ? <Repos {...props} /> : <Queue {...props} />;
}
