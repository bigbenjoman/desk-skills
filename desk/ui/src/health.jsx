// The Health screen (screen-spec 9.7): every check the passes last ran, failing ones first with why,
// how long, what each holds and its fix, then desk's own row. Read from GET /api/health, again on each
// snapshot and whenever the stream's health badge carries a new `rev`, so it moves as the passes record.
import { Hold, PaneHead, ResourceStamp, Unanswered } from './loading.jsx';
import { readAgain } from './resources.js';
import { useRead } from './connection.jsx';
import { Command, clock } from './system.jsx';

// The stamp's place comes before the line, which is read later and varies in length, so it never moves.
export function PageHead({ title, sub }) {
  return <PaneHead title={title}>
    <ResourceStamp url={title === 'Decisions' ? '/api/decisions' : '/api/health'} />
    {sub && <span className="text-[13px] whitespace-nowrap text-muted-fg tabular-nums" data-sub="">{sub}</span>}
  </PaneHead>;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const GLYPH = { ok: ['●', 'text-done'], moving: ['◌', 'text-run'], stale: ['◆', 'text-needs'], failed: ['✕', 'text-fail'] };
const Glyph = ({ state }) => <span aria-hidden="true" className={`w-3 shrink-0 text-center font-semibold ${GLYPH[state][1]}`}>{GLYPH[state][0]}</span>;

// "1 check failing · 8 pass · checked 10:07", or with every row passing only "All 8 checks pass · checked 10:07".
export function healthLine({ rows, at }) {
  const failing = rows.filter((r) => r.state === 'failed').length;
  const moving = rows.filter((r) => r.state === 'moving').length;
  const stale = rows.filter((r) => r.state === 'stale').length;
  const pass = rows.length - failing - moving - stale;
  const checked = at ? ` · checked ${clock(at)}` : '';
  if (!failing && !moving && !stale) return `All ${plural(rows.length, 'check')} pass${checked}`;
  return [failing && `${plural(failing, 'check')} failing`, stale && `${stale} to reinstall`, moving && `${moving} moving`, `${pass} pass`]
    .filter(Boolean).join(' · ') + checked;
}

function FailingCheck({ row }) {
  const said = ` · ${row.runs > 1 ? `failing ${row.runs} passes` : 'failing on the last pass'} · ${row.holds}`;
  return (
    <li className="flex items-start gap-3 rounded-lg border border-fail-bd bg-card px-4 py-3.5" data-row={row.id}>
      <Glyph state="failed" />
      <span className="w-20 shrink-0 font-semibold">{row.name}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <p className="m-0 text-[13.5px] leading-5" data-line=""><b className="font-semibold">{row.why}</b>{said}</p>
        {(row.fix || row.run) && <span className="text-xs font-medium">Fix</span>}
        {row.fix && <p className="m-0 text-[13px] text-muted-fg">{row.fix}</p>}
        {row.run && <div className="flex items-center gap-2 text-[13px]" data-run=""><span className="shrink-0">Run:</span><div className="min-w-0 flex-1"><Command text={row.run} /></div></div>}
      </div>
      {row.since && <span className="shrink-0 text-xs text-muted-fg tabular-nums">since {clock(row.since)}</span>}
    </li>
  );
}

function DeskRow({ row }) {
  const when = row.state === 'moving' && row.since ? `since ${clock(row.since)}` : `checked ${clock(row.at)}`;
  return (
    <li className="flex items-baseline gap-3 px-4 py-2.5 text-[13px]" data-row="desk">
      <Glyph state={row.state} />
      <span className="w-20 shrink-0 font-medium">desk</span>
      <span className={`min-w-0 flex-1 ${row.state === 'ok' ? 'text-muted-fg' : ''}`} data-line="">
        {row.text}
        {row.link && <> <a href={row.link} title="Opens in your browser" onClick={(e) => { e.preventDefault(); window.desk?.openExternal?.(row.link); }}
          className="font-medium whitespace-nowrap text-foreground underline decoration-ring underline-offset-3">See the check ↗</a></>}
        {row.run && <div className="mt-2" data-run=""><Command text={row.run} /></div>}
      </span>
      <span className="shrink-0 text-xs text-muted-fg tabular-nums" data-when="">{when}</span>
    </li>
  );
}

function PassingCheck({ row }) {
  return (
    <li className="flex items-baseline gap-3 px-4 py-2.5 text-[13px]" data-row={row.id}>
      <Glyph state="ok" />
      <span className="w-20 shrink-0 font-medium">{row.name}</span>
      <span className="min-w-0 flex-1 text-muted-fg" data-line="">{row.text}</span>
    </li>
  );
}

// What the rows say, but for the digits, which are all one width. A row that says something new can take
// another line or lose its command, moving every row under it, so the rows are then drawn afresh together;
// a time, a count or the disk's GB moving on by a digit leaves them be.
const shapeOf = (rows) => JSON.stringify(rows).replace(/\d/g, '0');

export function Health({ snapshot, get = (u, o) => fetch(u, o) }) {
  // A read that fails after one answered keeps that answer and says nothing (connection.jsx useRead).
  const read = useRead(get, '/api/health', `${snapshot?.at} ${snapshot?.health?.rev}`, "desk can't read the health checks.");
  const h = read?.body ?? null;
  const error = read?.error ?? null;
  const failing = h?.rows.filter((r) => r.state === 'failed' && r.id !== 'desk') ?? [];
  const desk = h?.rows.find((r) => r.id === 'desk');
  const rest = h?.rows.filter((r) => r.id !== 'desk' && r.state !== 'failed') ?? [];
  return (
    <main className="flex h-full min-h-0 flex-col" aria-label="Health">
      <PageHead title="Health" sub={h && healthLine(h)} />
      <div className="flex max-w-[1080px] flex-col gap-4 overflow-auto p-5">
        {!h && !error && <Hold className="h-9 w-full" />}
        {error && <Unanswered error={error} retry={() => readAgain('/api/health')} />}
        {h && (
          <div key={shapeOf(h.rows)} className="flex flex-col gap-4 tabular-nums" data-checks="">
            {failing.length > 0 && <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Failing checks">{failing.map((r) => <FailingCheck key={r.id} row={r} />)}</ul>}
            {/* desk's own row is first unless it passes, then last. */}
            <ul className="m-0 list-none divide-y divide-border overflow-hidden rounded-lg border border-border bg-card p-0" aria-label="Checks">
              {desk && desk.state !== 'ok' && <DeskRow row={desk} />}
              {rest.map((r) => <PassingCheck key={r.id} row={r} />)}
              {desk && desk.state === 'ok' && <DeskRow row={desk} />}
            </ul>
          </div>
        )}
      </div>
    </main>
  );
}
