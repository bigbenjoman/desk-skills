// The Decisions screen (screen-spec 10), as its approved board draws it: the calls desk took on its
// recommendation since the latest check-in, grouped by ticket, the ticket with the newest call first and
// the newest call first within it. Each shows its question as it was asked, what was chosen and the other
// options, beside where its ticket is now (the snapshot's row). Read from GET /api/decisions, again on
// each snapshot and whenever the stream's decisions badge carries a new `rev`.
// /decisions is every repo's, /decisions/<repo> one repo's, and /decisions/<repo>/<check> one repo's
// opened from a health check (health.jsx decisionsPath), whose evidence stays above them.
import { Hold, Unanswered } from './loading.jsx';
import { Afresh, BoardHead, BoardTable, Callout, CELL, Filters, GUTTER, NoMatches, RepoLink, RepoTabs, ROW, Tag, TextLink, useFilter, useRepoNames } from './boards.jsx';
import { readAgain } from './resources.js';
import { useRead } from './connection.jsx';
import { Evidence, shapeOf } from './health.jsx';
import { clock } from './system.jsx';
import { stateOf, TAG_TONE } from './ticket.jsx';
import { ticketPath, workerPath } from './routes.js';
import { ROUTING } from './routing.js';
import { capital, decoded, stageName } from './words.js';

const sinceText = (d) => (d.checkin ? `the ${clock(d.since)} check-in` : clock(d.since));

// The items as groups by ticket: [{ ticket, repo, items }], in the order above.
function byTicket(items) {
  const groups = new Map();
  for (const i of [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const k = `${i.repo}\0${i.ticket}`;
    if (!groups.has(k)) groups.set(k, { ticket: i.ticket, repo: i.repo, items: [] });
    groups.get(k).items.push(i);
  }
  return [...groups.values()];
}

// The states that ask for the person. A row in one that is put off, or held behind another item, says so
// only in its group, which the Queue shows in the state's place (desk-q-model needsGroups). One whose step
// is someone else's carries their name (`owner`), and stateOf says it waits on them.
const ASKS = new Set(['needs', 'stuck', 'failed', 'unadmitted']);
// Where a ticket is now, from the snapshot's rows: { stage, word, tone, running }. One the snapshot does
// not hold is Unknown, never guessed from its decision.
function whereNow(snapshot, repo, ticket) {
  const slug = (snapshot?.repos ?? []).find((r) => r.name === repo)?.slug;
  const row = (snapshot?.tickets?.[slug] ?? []).find((t) => t.key === ticket);
  if (!row) return { stage: 'Unknown', word: 'Unknown', tone: 'neutral', running: false };
  const moved = ASKS.has(row.state) && (row.group === 'putoff' || row.group === 'waiting');
  const [, word, tone] = stateOf(moved ? { state: row.group } : row);
  const stage = typeof row.stage === 'string' ? row.stage : row.stage?.label;
  return { stage: stage ? stageName(stage) : 'Not reported', word: capital(word), tone: TAG_TONE[tone] ?? 'neutral', running: row.state === 'running' };
}

function Decision({ d, now, snapshot, go, routes }) {
  const others = (d.options ?? []).filter((o) => o !== d.chose);
  const page = ticketPath(d.repo, d.ticket);
  const toTicket = d.ticket && routes.ticket;
  const toWorker = d.ticket && now.running && routes.workers;
  return (
    <tr className={ROW} data-decision={d.id} data-row={d.id}>
      <td className={`${CELL} align-top`}>
        {toTicket ? <TextLink data-place={`ticket-${d.id}`} onClick={() => go?.(page)}>{d.ticket}</TextLink> : <span className="font-medium">{d.ticket ?? 'No ticket'}</span>}
        <span className="block text-xs text-muted-fg tabular-nums">{clock(d.at)}</span>
      </td>
      <td className={`${CELL} truncate align-top`}><RepoLink name={d.repo} snapshot={snapshot} routes={routes} go={go} /></td>
      <td className={`${CELL} truncate align-top`} title={now.stage} data-stage="">{now.stage}</td>
      {/* A tag naming who a ticket waits on wraps in its column rather than run into the next. */}
      <td className={`${CELL} align-top`}><Tag tone={now.tone} data-disposition="" style={{ whiteSpace: 'normal' }}>{now.word}</Tag></td>
      <td className={`${CELL} align-top break-words`}>
        <p className="m-0 leading-5" data-question="">{d.question}</p>
        <p className="m-0 mt-1 leading-5" data-chose="">
          <b className="font-semibold">Chose</b> {d.chose}{d.was && <span className="text-muted-fg"> (overridden{d.by ? ` by ${d.by}` : ''}; desk chose {d.was})</span>}
        </p>
        {others.length > 0 && <p className="m-0 mt-1 text-xs leading-[18px] text-muted-fg" data-others="">{others.length === 1 ? 'Other option' : 'Other options'}: {others.join('; ')}</p>}
      </td>
      <td className={`${CELL} align-top`}>
        {toWorker ? <TextLink data-place={`inspect-${d.id}`} aria-label={`Worker on ${d.ticket}`} onClick={() => go?.(workerPath(d.repo, d.ticket))}>Worker</TextLink>
          : toTicket ? <TextLink data-place={`inspect-${d.id}`} aria-label={`Ticket ${d.ticket}`} onClick={() => go?.(page)}>Ticket</TextLink> : <span className="text-muted-fg">None</span>}
      </td>
    </tr>
  );
}

// The health check the decisions were opened from (`row`), as the health read has it now. `shape` is what its
// evidence says, which is drawn afresh with it.
function Incident({ id, read, row, shape, go }) {
  return (
    <Callout tone={row?.state === 'failed' ? 'warn' : 'plain'} data-incident={id} role="region" aria-label={`Health check ${id}`}>
      <div className="flex items-start gap-3">
        <b className="shrink-0 font-semibold">{row?.name ?? id}{row?.state === 'ok' ? ' passes now' : ''}</b>
        <div key={shape} className="min-w-0 flex-1 tabular-nums">
          {row ? <Evidence row={row} /> : read?.error ? <Unanswered error={read.error} retry={() => readAgain('/api/health')} />
            : read ? <p className="m-0">The latest health read does not list this check.</p> : <Hold className="h-5 w-full" />}
        </div>
        <TextLink className="shrink-0" data-place="back-to-health" onClick={() => go?.('/health')}>Back to Health</TextLink>
      </div>
    </Callout>
  );
}

const COLS = [{ name: 'Ticket', w: 12 }, { name: 'Repository', w: 14 }, { name: 'Stage', w: 14 }, { name: 'Disposition', w: 13 }, { name: 'Reason', w: 37 }, { name: 'Inspect', w: 10 }];

export function Decisions({ path = '/decisions', go, routes = {}, snapshot, sized = snapshot != null, get = (u, o) => fetch(u, o) }) {
  const [repo = null, check = null] = path.split('/').slice(2).filter(Boolean).map(decoded);
  const read = useRead(get, '/api/decisions', `${snapshot?.at} ${snapshot?.decisions?.rev}`, "desk can't read the decisions.");
  const d = read?.body ?? null;
  const error = read?.error ?? null;
  const health = useRead(get, check ? '/api/health' : null, `${snapshot?.at} ${snapshot?.health?.rev}`, "desk can't read the health checks.");
  const incident = health?.body?.rows.find((r) => r.id === check) ?? null, shape = check && shapeOf([!!health, health?.error, incident]);
  const filter = useFilter('decisions-filter');
  const inRepo = (d?.items ?? []).filter((i) => !repo || i.repo === repo).map((i) => ({ i, now: whereNow(snapshot, i.repo, i.ticket) }));
  const shown = inRepo.filter(({ i, now }) => filter.keeps([i.ticket, i.repo, i.question, i.chose, ...(i.options ?? []), now.stage, now.word], now.word));
  const nowOf = new Map(shown.map(({ i, now }) => [i, now]));
  const groups = byTicket(shown.map(({ i }) => i));
  const repos = useRepoNames(snapshot, d?.items, repo, sized);
  // What sets the height of the rows: a call that says something new, or a ticket's state in more words, can
  // take another line, moving every row under it and the line that closes the page.
  const rowsBy = JSON.stringify([d?.items, inRepo.map(({ now }) => now.word)]);
  return (
    <main className="flex h-full min-h-0 flex-col" aria-label="Decisions">
      <BoardHead title="Decisions" line={d && `${d.items.length} since ${sinceText(d)}`} url="/api/decisions" data-sub="" />
      <div className={`flex min-h-0 flex-1 flex-col gap-4 overflow-auto pb-6 ${GUTTER}`}>
        {check && <Incident id={check} read={health} row={incident} shape={shape} go={go} />}
        {/* The evidence takes the lines its words need, so what is under it is drawn afresh when they change. */}
        <Afresh by={shape} className="flex flex-col gap-4">
          <RepoTabs label="Decisions by repository" all="All decisions" base="/decisions" repos={repos} current={repo} go={go} />
          <Filters noun="decisions" by="disposition" filter={filter} groups={inRepo.map(({ now }) => now.word)} n={d ? shown.length : null} />
          {!d && !error && <Hold className="h-9 w-full shrink-0" />}
          {error && <Unanswered error={error} retry={() => readAgain('/api/decisions')} />}
          {d && !inRepo.length && <p className="m-0 text-[13px] text-muted-fg" data-empty="">No decisions taken{repo ? ` in ${repo}` : ''} since {sinceText(d)}.</p>}
          {inRepo.length > 0 && !shown.length && <NoMatches clear={filter.clear} />}
          {groups.length > 0 && (
            <Afresh by={rowsBy}>
              <BoardTable label="Decisions" cols={COLS}>
                {groups.map((g) => (
                  <tbody key={`${g.repo} ${g.ticket}`} aria-label={`${g.ticket ?? 'No ticket'} in ${g.repo}`} data-group={g.ticket ?? ''}>
                    {g.items.map((i) => <Decision key={i.id} d={i} now={nowOf.get(i)} snapshot={snapshot} go={go} routes={routes} />)}
                  </tbody>
                ))}
              </BoardTable>
            </Afresh>
          )}
          {/* Under rows not read yet it would be pushed down as they arrive, so it waits for them. */}
          {routes.models && (d || error) && (
            <Afresh by={`${error} ${rowsBy}`}>
              <p className="m-0 text-[13px] text-muted-fg" data-closing="">These are the calls Desk took for you. <TextLink data-place="routing" onClick={() => go?.(ROUTING)}>See what each ticket waits for →</TextLink></p>
            </Afresh>
          )}
        </Afresh>
      </div>
    </main>
  );
}
