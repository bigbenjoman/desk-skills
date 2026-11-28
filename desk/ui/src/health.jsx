// The Health screen (screen-spec 9.7): every check the passes last ran, failing ones first with why,
// how long, what each holds and its fix, then desk's own row. Read from GET /api/health, again on each
// snapshot and whenever the stream's health badge carries a new `rev`, so it moves as the passes record.
import { useEffect, useState } from 'react';
import { Command, clock } from './system.jsx';

// [body, error] of GET `url`, read again whenever `again` changes. `what` names it in the error.
export function useRead(get, url, again, what) {
  const [read, setRead] = useState(null);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await get(url);
        const body = await r.json();
        if (live) setRead(r.ok ? { body } : { error: body?.error?.message ?? `desk can't read ${what}.` });
      } catch { if (live) setRead((was) => (was?.body ? was : { error: `The server didn't answer, so ${what} can't be read.` })); }
    })();
    return () => { live = false; };
  }, [get, url, again, what]);
  return read;
}

export function PageHead({ title, sub }) {
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-3 border-b border-border px-5">
      <h1 className="text-lg leading-6 font-semibold tracking-tight whitespace-nowrap">{title}</h1>
      {sub && <span className="text-[13px] whitespace-nowrap text-muted-fg tabular-nums" data-sub="">{sub}</span>}
    </div>
  );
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
  const runs = row.runs > 1 ? `failing ${row.runs} passes` : 'failing on the last pass';
  return (
    <li className="flex items-start gap-3 rounded-lg border border-fail-bd bg-card px-4 py-3.5" data-row={row.id}>
      <Glyph state="failed" />
      <span className="w-20 shrink-0 font-semibold">{row.name}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <p className="m-0 text-[13.5px] leading-5" data-line=""><b className="font-semibold">{row.why}</b> · {runs} · {row.holds}</p>
        {(row.fix || row.run) && <span className="text-xs font-medium">Fix</span>}
        {row.fix && <p className="m-0 text-[13px] text-muted-fg">{row.fix}</p>}
        {row.run && <div className="flex items-center gap-2 text-[13px]" data-run=""><span className="shrink-0">Run:</span><div className="min-w-0 flex-1"><Command text={row.run} /></div></div>}
      </div>
      {row.since && <span className="shrink-0 text-xs text-muted-fg tabular-nums">since {clock(row.since)}</span>}
    </li>
  );
}

function DeskRow({ row }) {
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
      <span className="shrink-0 text-xs text-muted-fg tabular-nums">{row.state === 'moving' && row.since ? `since ${clock(row.since)}` : `checked ${clock(row.at)}`}</span>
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

export function Health({ snapshot, get = (u, o) => fetch(u, o) }) {
  const read = useRead(get, '/api/health', `${snapshot?.at} ${snapshot?.health?.rev}`, 'the health checks');
  const h = read?.body;
  const failing = h?.rows.filter((r) => r.state === 'failed' && r.id !== 'desk') ?? [];
  const desk = h?.rows.find((r) => r.id === 'desk');
  const rest = h?.rows.filter((r) => r.id !== 'desk' && r.state !== 'failed') ?? [];
  return (
    <main className="flex h-full min-h-0 flex-col" aria-label="Health">
      <PageHead title="Health" sub={h && healthLine(h)} />
      <div className="flex max-w-[1080px] flex-col gap-4 overflow-auto p-5">
        {!read && <p className="m-0 text-sm text-muted-fg">Reading the health checks…</p>}
        {read?.error && <p role="alert" className="m-0 rounded-md border border-fail-bd bg-fail-bg px-3 py-2 text-[13px]">{read.error}</p>}
        {failing.length > 0 && <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Failing checks">{failing.map((r) => <FailingCheck key={r.id} row={r} />)}</ul>}
        {h && (
          <ul className="m-0 list-none divide-y divide-border overflow-hidden rounded-lg border border-border bg-card p-0" aria-label="Checks">
            {desk && desk.state !== 'ok' && <DeskRow row={desk} />}
            {rest.map((r) => <PassingCheck key={r.id} row={r} />)}
            {desk && desk.state === 'ok' && <DeskRow row={desk} />}
          </ul>
        )}
      </div>
    </main>
  );
}
