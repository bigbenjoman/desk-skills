// The Decisions screen (screen-spec 10): the calls desk took on its recommendation since the latest
// check-in, grouped by ticket, the ticket with the newest call first and the newest call first within
// it. Each shows its question as it was asked, what was chosen and the other options. Read from
// GET /api/decisions, again on each snapshot and whenever the stream's decisions badge carries a new `rev`.
import { Hold, Unanswered } from './loading.jsx';
import { readAgain } from './resources.js';
import { useRead } from './connection.jsx';
import { PageHead } from './health.jsx';
import { clock } from './system.jsx';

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

function Decision({ d }) {
  const others = d.options.filter((o) => o !== d.chose);
  return (
    <li className="flex flex-col gap-2.5 rounded-lg border border-border bg-card px-4 py-3.5" data-decision={d.id}>
      <div className="flex items-baseline gap-1.5 text-[12.5px]">
        <span className="font-mono font-medium">{d.ticket}</span>
        <span className="text-muted-fg tabular-nums">· {clock(d.at)} · {d.repo}</span>
      </div>
      <p className="m-0 text-sm leading-[21px]" data-question="">{d.question}</p>
      <p className="m-0 flex items-start gap-2 text-[13.5px]" data-chose="">
        <span aria-hidden="true" className="text-done">✓</span>
        <span><b className="font-semibold">Chose</b> {d.chose}{d.was && <span className="text-muted-fg"> (overridden{d.by ? ` by ${d.by}` : ''}; desk chose {d.was})</span>}</span>
      </p>
      {others.length > 0 && (
        <p className="m-0 flex items-start gap-2 text-[13px] text-muted-fg" data-others="">
          <span aria-hidden="true">○</span>
          <span>{others.length === 1 ? 'Other option' : 'Other options'}: {others.join('; ')}</span>
        </p>
      )}
    </li>
  );
}

export function Decisions({ snapshot, get = (u, o) => fetch(u, o) }) {
  const read = useRead(get, '/api/decisions', `${snapshot?.at} ${snapshot?.decisions?.rev}`, "desk can't read the decisions.");
  const d = read?.body ?? null;
  const error = read?.error ?? null;
  const groups = d ? byTicket(d.items) : [];
  return (
    <main className="flex h-full min-h-0 flex-col" aria-label="Decisions">
      <PageHead title="Decisions" sub={d && `${d.items.length} since ${sinceText(d)}`} />
      <div className="flex max-w-[980px] flex-col gap-3.5 overflow-auto p-5">
        {!d && !error && <Hold className="h-9 w-full" />}
        {error && <Unanswered error={error} retry={() => readAgain('/api/decisions')} />}
        {d && !d.items.length && <p className="m-0 text-sm text-muted-fg" data-empty="">No decisions taken since {sinceText(d)}.</p>}
        {/* A call that says something new can take another line, moving every card under it, so the cards are
            then drawn afresh together. */}
        {groups.length > 0 && (
          <div key={JSON.stringify(d.items)} className="flex flex-col gap-3.5">
            {groups.map((g) => (
              <section key={`${g.repo} ${g.ticket}`} aria-label={`${g.ticket} in ${g.repo}`} data-group={g.ticket}>
                <ul className="m-0 flex list-none flex-col gap-2.5 p-0">{g.items.map((i) => <Decision key={i.id} d={i} />)}</ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
