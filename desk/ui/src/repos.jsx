// The Repos screen (screen-spec §4, drawn as the approved Dispatch board), at /repos: the totals, then one
// row per repo with desk-q's home figures, each named batch under its repo, and any repo whose setup was
// never finished. Read only. A row opens its Queue (/repos/<id>, queue.jsx), and a repo's Needs-you cell the
// Inbox filtered to that repo. The rows come from the server's home read (desk-ui.mjs GET /api/repos), the
// live snapshot's until it answers. Under the table, merge time by stage and time parked by cause, each a
// fold closed on its headline (GET /api/levers/ops).
import { useId, useRef, useState } from 'react';
import { Afresh, Callout, matches, NoMatches, PAGE, Results, Search, Summary, TABLE, TABLE_BOX, TD, TextLink, TH, TITLE } from './boards.jsx';
import { Hold, ResourceStamp } from './loading.jsx';
import { fullName, TicketLink } from './frame.jsx';
import { useKept } from './kept.js';
import { useMoved, useRead } from './connection.jsx';
import { inboxRepoPath, mapAt, ticketPath } from './routes.js';
import { useHoverPreload } from './preload.js';
import { Queue, passLine } from './queue.jsx';
import { TEXT } from './ticket.jsx';
import { UnblockMap } from './unblock.jsx';

const DASH = <span className="text-muted-fg">–</span>;
const COLS = ['Repo', 'Last pass', 'Run', 'Ready', 'Merging', 'Wait', 'Needs you', 'Done', 'Workers'];
const SMALL = 'mt-0.5 block text-xs font-normal text-muted-fg';
// The owner a repo's slug names: `acme__desk` is acme's.
const ownerOf = (slug) => (slug.includes('__') ? slug.slice(0, slug.indexOf('__')) : null);
// A repo's name over its owner, as two lines.
const Name = ({ r, open = null, muted = false }) => (
  <>
    {open ? <TextLink onClick={() => open()} title={fullName(r.slug)} className={muted ? 'font-normal! text-inherit!' : ''}>{r.name}</TextLink> : <span className="font-medium">{r.name}</span>}
    {ownerOf(r.slug) && <span className={SMALL}>{ownerOf(r.slug)}</span>}
  </>
);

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

// `all` opens the Workers screen, where it exists and the repo has a worker running.
function Workers({ r, open, all = null }) {
  const id = useId();
  const w = r.workers;
  if (!w) return DASH;
  const count = `${w.running} of ${w.allowed ?? w.cap}`;
  return (
    <span className="flex flex-col items-start gap-1 whitespace-nowrap tabular-nums">
      {all && w.running > 0 ? <TextLink data-place="workers" onClick={() => all()}>View {count}<span aria-hidden="true"> →</span></TextLink> : <span>{count}</span>}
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
      <tr data-repo={r.id}>
        <td className={TD}><Name r={r} /></td>
        <td colSpan={COLS.length - 1} className={`${TD} text-fail`}>✕ desk can't read this repo: {r.error}</td>
      </tr>
    );
  }
  return (
    <tr data-repo={r.id} data-preload={`/repos/${r.id}`} onClick={open} className={`cursor-pointer hover:bg-subtle ${r.supervisor_off ? 'text-muted-fg' : ''}`} data-muted={r.supervisor_off ? '' : undefined}>
      <td className={TD}><Name r={r} open={open} muted={r.supervisor_off} /></td>
      <td className={TD} data-cell="last-pass"><LastPass r={r} /></td>
      <td className={`${TD} tabular-nums`}>{r.running}</td>
      <td className={`${TD} tabular-nums`}>{r.ready}</td>
      <td className={`${TD} tabular-nums`}>{r.merging}</td>
      <td className={`${TD} tabular-nums`}>{r.waiting}</td>
      <td className={`${TD} whitespace-nowrap`} data-cell="needs" onClick={inbox ?? undefined}>
        {inbox ? <button type="button" data-place="needs" title={`Open ${r.name}'s items in the Inbox`} className="rounded-sm font-medium text-needs hover:underline">◆ {r.needs_you}</button>
          : r.needs_you > 0 ? <span className="font-medium text-needs">◆ {r.needs_you}</span> : DASH}
        {r.put_off > 0 && <span className={SMALL}>+{r.put_off} put off</span>}
      </td>
      <td className={`${TD} whitespace-nowrap tabular-nums`} data-cell="done">{r.done}{r.all_done_by && <span className={SMALL} title="When all of its tickets should be done">{/\d/.test(r.all_done_by) ? `all by ${r.all_done_by}` : r.all_done_by}</span>}</td>
      <td className={TD} data-cell="workers"><Workers r={r} open={openTicket} all={routes?.workers ? () => go('/workers') : null} /></td>
    </tr>
  );
}

// A named batch, indented under its repo: home counts only its running and needs-you tickets.
function BatchRow({ b, go }) {
  const open = () => go(`/repos/${b.id}`);
  return (
    <tr data-repo={b.id} data-under="" data-preload={`/repos/${b.id}`} onClick={open} className="cursor-pointer text-muted-fg hover:bg-subtle">
      <td className={`${TD} pl-6!`}><button type="button" onClick={(e) => { e.stopPropagation(); open(); }} className="rounded-sm text-left hover:underline">{b.name}</button></td>
      <td className={TD}>batch</td>
      <td className={`${TD} tabular-nums`}>{b.running}</td>
      <td className={TD}>{DASH}</td><td className={TD}>{DASH}</td><td className={TD}>{DASH}</td>
      <td className={TD}>{b.needs_you > 0 ? <span className="font-medium text-needs">◆ {b.needs_you}</span> : DASH}</td>
      <td className={TD}>{DASH}</td><td className={TD}>{DASH}</td>
    </tr>
  );
}

// A fold that opens on its summary: closed on load, its title and headline on one ruled line.
function Fold({ title, line, id, open = false, turned, children }) {
  return (
    <details className="group border-b border-border" data-fold={id} open={open} onToggle={(e) => turned(e.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-baseline gap-2 rounded-sm py-3.5 text-[13px] font-semibold [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-[10px] transition-transform group-open:rotate-90">▶</span>
        <span className="shrink-0">{title}</span><span aria-hidden="true">·</span>
        <span className="min-w-0" data-line="">{line}</span>
      </summary>
      <div className="mb-3.5 rounded-lg border border-border bg-card">{children}</div>
    </details>
  );
}

const FOLD_TH = 'h-9 px-4 text-xs font-medium text-muted-fg';
// Merge time by stage and time parked by cause, moved here from the Levers page (board 8): GET /api/levers/ops,
// read again with each new Levers build. Read at once, but not drawn while `waiting` for what is above it, and
// drawn afresh whenever `above`, which says what sets that height, changes.
export function MergeAndParking({ snapshot, get, waiting = false, above }) {
  const read = useRead(get, '/api/levers/ops', snapshot?.levers?.built?.as_of, "desk can't read merge time and parking.");
  // Kept out here, as the folds are drawn afresh: which are open.
  const [open, setOpen] = useState({});
  const fold = (id) => ({ id, open: !!open[id], turned: (on) => setOpen((o) => (!!o[id] === on ? o : { ...o, [id]: on })) });
  const ops = read?.body;
  if (waiting) return null;
  if (read?.error) return <Afresh by={above}><p className="m-0 text-[13px] text-muted-fg" data-ops-error="">Merge time and parking: {read.error}</p></Afresh>;
  if (!ops || (!ops.merge && !ops.parked)) return null;
  const { merge, parked } = ops;
  return (
    <Afresh by={above}><section aria-labelledby="mp-h" className="flex flex-col">
      <h2 id="mp-h" className="m-0 flex items-baseline gap-3 text-[17px] leading-6 font-semibold tracking-tight">Merge time and parking<span className="text-[13px] font-normal text-muted-fg">all repos</span></h2>
      {merge && (
        <Fold {...fold('merge')} title="Merge time by stage" line={merge.line}>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr className="border-b border-border"><th scope="col" className={`${FOLD_TH} text-left`}>Repo</th><th scope="col" className={`${FOLD_TH} text-right`}>Merged PRs</th>
              {merge.stages.map((s) => <th key={s.key} scope="col" className={`${FOLD_TH} text-right`}>{s.label}</th>)}</tr></thead>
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
        <Fold {...fold('parked')} title="Time parked by cause" line={parked.line}>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr className="border-b border-border"><th scope="col" className={`${FOLD_TH} text-left`}>Cause</th><th scope="col" className={`${FOLD_TH} text-right`}>Hours</th><th scope="col" className={`${FOLD_TH} text-right`}>Tickets</th></tr></thead>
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
    </section></Afresh>
  );
}

// `sized` is whether the snapshot is in, or known not to be coming (App.jsx).
export function Repos({ go, snapshot, sized = snapshot != null, routes = {}, get = (u, o) => fetch(u, o) }) {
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
  // Nothing has said which repos there are: neither the read nor a snapshot.
  const unread = !home && !snapshot?.repos;
  // The totals' second lines and the callout give the page its height, and come from the snapshot and the
  // repos: nothing is drawn under the totals until both are known, or known not to be coming.
  // `tried` is whether the repos read has ever ended: one tried again after it failed is null until it does.
  const tried = useRef(false);
  tried.current ||= !!read;
  const drawn = sized && (!unread || tried.current);
  const readyIn = repos.filter((r) => r.ready > 0).length;
  const needs = snapshot?.needs_you?.count ?? sum('needs_you');
  const runningSub = drawn && m ? [m.cap != null && `cap ${m.cap}`, m.room != null && `room for ${m.room} more`].filter(Boolean).join(' · ') : null;
  const readySub = drawn && noSlot ? `${noSlot} with no free slot` : null;
  // What sets where each part under the totals stands, and the columns' widths, until the repos are read: when
  // it changes they are drawn afresh, never moved. From then on a new answer is taken in place.
  const says = JSON.stringify(home ? 'read' : [unread, read?.error ?? null, !!(runningSub || readySub), readyIn > 0]);
  // What the search leaves: a repo by its own name, its owner's or one of its batches'.
  const [find, setFind] = useKept('repos-find', '');
  const shown = repos.filter((r) => matches(find, [r.name, fullName(r.slug), ...(r.batches ?? []).map((b) => b.name)]));
  const shownIdle = idle.filter((name) => matches(find, [name]));
  const shownUnset = notSetUp.filter((x) => matches(find, [fullName(x.slug)]));
  const results = shown.length + shownIdle.length + shownUnset.length;
  // The row the pointer rests on, or focus lands on, has its Queue preloaded (preload.js).
  const hover = useHoverPreload(get, snapshot);
  return (
    <div className={`${PAGE} gap-4`}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h1 className={TITLE}>Repos</h1><ResourceStamp className="ml-auto w-auto! max-w-none!" url="/api/repos" />
      </header>
      <Summary data-totals="" unread={unread || !drawn} pending={!drawn} items={[
        { id: 'repos', label: n === 1 ? 'Repository' : 'Repositories', value: n },
        { id: 'running', label: 'Running', value: sum('running'), sub: runningSub },
        { id: 'ready', label: 'Ready', value: sum('ready'), sub: readySub },
        { id: 'needs_you', label: 'Needs you', value: needs },
      ]} />
      {!drawn ? <Hold className="h-24 w-full" /> : (
        <Afresh by={says} className="flex flex-col gap-4">
          {readyIn > 0 && (
            <Callout tone="plain" data-callout-ready="">
              <p className="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <b className="font-semibold">{sum('ready')} ready {readyIn === 1 ? 'in one queue' : `across ${readyIn} queues`}</b>
                <span>Confirm the route and available slots before starting.</span>
                {routes.inbox && needs > 0 && <TextLink className="ml-auto" onClick={() => go('/inbox')}>Inspect holds<span aria-hidden="true"> →</span></TextLink>}
              </p>
            </Callout>
          )}
          {read?.error && <p role="alert" className="m-0 rounded-lg border border-fail-bd bg-fail-bg px-4 py-2 text-[13px]">{read.error}{snapshot?.repos ? ' The table shows the last snapshot.' : ''}</p>}
          <div className="mt-2 flex items-center gap-2.5">
            <Search label="Search repositories" value={find} onChange={setFind} />
            {!unread && <Results n={results} />}
          </div>
          {unread ? null : n > 0 && !results ? <NoMatches clear={() => setFind('')} /> : (
            <div className={TABLE_BOX}>
              <table className={TABLE} {...hover}>
                <thead>
                  <tr>{COLS.map((c) => <th key={c} scope="col" aria-sort={c === 'Needs you' ? 'descending' : undefined} className={TH}>{c}</th>)}</tr>
                </thead>
                <tbody>
                  {shown.flatMap((r) => [<RepoRow key={r.id} r={r} go={go} routes={routes} />, ...(r.error ? [] : (r.batches ?? []).map((b) => <BatchRow key={b.id} b={b} go={go} />))])}
                  {shownIdle.map((name) => (
                    <tr key={`idle ${name}`} data-repo={name} className="text-muted-fg">
                      <td className={TD}>{name}</td><td colSpan={COLS.length - 1} className={TD}>no batch yet</td>
                    </tr>
                  ))}
                  {shownUnset.map((x) => (
                    <tr key={`unset ${x.slug}`} data-repo={x.slug} className="text-muted-fg">
                      <td className={TD}><Name r={x} /></td>
                      <td className={TD} data-cell="last-pass" title="Its desk config is missing. Run /desk-setup in it to finish.">◌ not set up</td>
                      <td colSpan={COLS.length - 2} />
                    </tr>
                  ))}
                  {n === 0 && <tr><td colSpan={COLS.length} className={`${TD} text-center text-muted-fg`}>No repos set up yet. Run /desk-setup in a repo to add it.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </Afresh>
      )}
      <MergeAndParking snapshot={snapshot} get={get} waiting={!drawn || !tried.current} above={says} />
    </div>
  );
}

// /repos is the table, /repos/<id> one repo's Queue, /repos/<slug>/map its unblock map.
export function ReposRoute(props) {
  const map = mapAt(props.path);
  if (map) return <UnblockMap key={map.slug} {...props} slug={map.slug} at={map.at} />;
  return props.path === '/repos' ? <Repos {...props} /> : <Queue {...props} />;
}
