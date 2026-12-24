// The route drawer (approved board v3 `detail`): one model at one effort, over the catalogue. Its benchmark result, then
// every route to it, each with its whole path, whether it can be used and why always in sight, and what it runs with
// behind Show details. It reads GET /api/models/<id> and changes nothing: plans are changed in Usage & costs.
import { useId, useState } from 'react';
import { useRead } from './connection.jsx';
import { Icon } from './icons.jsx';
import { Hold, Unanswered } from './loading.jsx';
import { costText, effortName, indexText, nameAt, readText, timeText } from './models-catalogue.js';
import { Site, Sub, Tag } from './models-parts.jsx';
import { behind, eligibility, factsOf, inOrder, isAt, limitsOn, missingOf, pricesOf, provenance, rationale } from './models-route.js';
import { keptNotice } from './models-sources.js';
import { readAgain, readTrusted, readUrl } from './resources.js';
import { useDialog } from './system.jsx';
import { plural } from './words.js';

const H3 = 'mt-4 mb-1 text-sm font-semibold';
const SAID = 'm-0 mb-3 text-[13px] text-muted-fg';
const LINK = 'text-[13px] font-medium text-focus underline underline-offset-2';

function Facts({ label, head, rows }) {
  const cell = 'border-b border-border p-2.5 text-left align-top font-normal';
  return (
    <div className="mb-3 overflow-hidden rounded-lg border border-border">
      <table aria-label={label} className="w-full border-separate border-spacing-0 text-[13px] leading-[19px] tabular-nums [&_tbody>tr:last-child>*]:border-b-0">
        <thead><tr>{head.map((h) => <th key={h} scope="col" className="border-b border-border bg-subtle p-2.5 text-left text-xs font-medium text-muted-fg">{h}</th>)}</tr></thead>
        <tbody>{rows.map(([name, value]) => (
          <tr key={name}><th scope="row" className={`${cell} w-[36%] text-muted-fg`}>{name}</th><td className={`${cell} break-words`}>{value}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}
const Lines = ({ of }) => <ul className="m-0 list-none p-0">{of.map((x) => <li key={x} className="mt-1 first:mt-0">{x}</li>)}</ul>;

// `detail` is the model as read, null until it is, or for good where that read `failed`.
function Benchmark({ e, effort, detail, failed, fx }) {
  if (!e?.measured) return <><h3 className={H3}>Benchmark</h3><p className={SAID}>No coding result{effort == null ? '' : ` at ${effortName(effort)}`} yet, so Desk can’t rank it.</p></>;
  const more = detail && behind(e, detail.observations), rate = fx?.[e.currency];
  const none = detail ? 'Not in this source' : failed ? 'Not read' : 'Loading…';
  return (
    <>
      <h3 className={H3}>Benchmark{e.version && ` · v${e.version.replace(/^v/i, '')}`}</h3>
      <p className={SAID}><Site name={e.source.attribution ?? e.source.site} site={e.source.site} />, {e.source.licence}<br />
        Result of {readText(e.as_of).split(',')[0]}{rate && ` · 1 ${e.currency} = £${rate.gbp}`}</p>
      <Facts label="Benchmark result" head={['Per task', 'Result']} rows={[
        ['Coding index', indexText(e)], ['Components', more?.components ?? none], ['Harness / version', more?.harness ?? none], ['Tokens', more?.tokens ?? none], ['Time', timeText(e)],
        ['API cost', <>{costText(e, fx)}{e.cost_caveat && <Sub>* Its source marks this cost with a caveat.</Sub>}</>], ['Plan cost', 'Not estimated. The API cost isn’t what your plan charges.'],
      ]} />
    </>
  );
}

function Route({ r, m, order, pools, fx, first }) {
  const [open, setOpen] = useState(first);
  const id = useId();
  const { lines, shared } = limitsOn(r, m.id, pools), prices = pricesOf(r, fx), from = provenance(r), missing = missingOf(r, m);
  return (
    <li data-route={r.id} className="border-t border-border py-3 first:border-t-0 first:pt-0">
      <div className="flex items-start gap-2.5">
        <h4 id={id} className="m-0 min-w-0 flex-1 font-mono text-[13px] leading-[21px] font-medium break-all select-text">{r.path}</h4>
        <Tag {...eligibility(r)} />
      </div>
      <p data-rationale="" className="mt-1 mb-2 text-[13px] text-muted-fg">{rationale(r, m, order)}</p>
      <button type="button" aria-expanded={open} aria-describedby={id} onClick={() => setOpen(!open)}
        className="min-h-7 rounded-md border border-border bg-background px-[9px] text-xs text-foreground hover:bg-muted">{open ? 'Hide details' : 'Show details'}</button>
      {open && (
        <div className="mt-2.5">
          <Facts label={`Details of ${r.path}${r.effort == null ? '' : ` at ${effortName(r.effort)}`}`} head={['Access', 'Details']} rows={[
            ...factsOf(r, m),
            ['Provider limits', lines.length ? <><Lines of={lines} />{shared && <Sub>{shared}</Sub>}</> : 'No reading'],
            ['£ per million tokens', prices.length ? prices.map((p) => <div key={p.from}>{p.text}<Sub>{p.from}</Sub></div>) : 'No price recorded'],
            ['Provenance', from.length ? <Lines of={from} /> : 'No source recorded'],
            ['Missing evidence', missing.length ? <Lines of={missing} /> : 'None'],
          ]} />
        </div>
      )}
    </li>
  );
}

function Routes({ detail, m, effort, order, fx }) {
  const routes = inOrder(detail.routes, effort);
  if (!routes.length) return <p data-no-route="" className={SAID}>{m.prohibited ? 'Desk never runs Fable, so it has no route here.' : 'Desk has no route to this model, so it can’t be run.'}</p>;
  return (
    <>
      <p className={SAID}>{plural(routes.length, 'route')}{routes.some((r) => isAt(r, effort)) ? '' : `, none at ${effortName(effort)}`}. Opening one starts nothing.</p>
      <ul aria-label="Provider routes" className="m-0 list-none p-0">{routes.map((r, i) => <Route key={r.id} r={r} m={m} order={order} pools={detail.pools} fx={fx} first={i === 0} />)}</ul>
    </>
  );
}

const readRoutes = readTrusted(readUrl, (url) => url);
// `m` is its row in the catalogue, ranked by `order`; `effort` the one it was opened at. Whatever opened it has the
// focus back once it closes (useDialog).
export function RouteDrawer({ m, effort, order, fx, owner, again, get, go, onClose }) {
  const [box, backdrop] = useDialog('[data-close]', onClose);
  const url = `/api/models/${encodeURIComponent(m.id)}${owner ? `?owner=${encodeURIComponent(owner)}` : ''}`;
  const read = useRead(get, url, again, "desk can't read this model's routes.", { read: readRoutes });
  const detail = read?.body?.items[0] ?? null, kept = keptNotice(read);
  const error = read?.error ?? (read && !detail ? 'Desk can’t read its model catalogue.' : null);
  const e = m.efforts.find((x) => x.effort === effort) ?? null;
  const top = detail && inOrder(detail.routes, effort).find((r) => isAt(r, effort));
  const to = (path) => (ev) => { ev.preventDefault(); onClose(); go(path); };
  return (
    <div {...backdrop} className="fixed inset-0 z-50 flex justify-end bg-overlay" style={{ WebkitAppRegion: 'no-drag' }}>
      <section ref={box} role="dialog" aria-modal="true" aria-labelledby="models-route-title" tabIndex={-1}
        className="h-full w-[485px] max-w-full overflow-auto border-l border-border bg-background p-[22px] text-foreground outline-none">
        <div className="flex items-start">
          <p className="m-0 pt-1.5 text-[13px] text-muted-fg">Models<span aria-hidden="true" className="mx-3">/</span><span className="sr-only">, </span>Route evidence</p>
          <button type="button" data-close="" aria-label="Close" onClick={onClose} className="ml-auto inline-flex size-8 items-center justify-center rounded-md border border-border hover:bg-muted"><Icon name="x" size={14} /></button>
        </div>
        <h2 id="models-route-title" className="mt-1 mb-1 text-[17px] font-semibold tracking-tight">{effort == null ? m.release : nameAt(m, { effort })}</h2>
        <p className="m-0 flex items-center gap-3 text-[13px] text-muted-fg">{m.publisher}{top ? <Tag {...eligibility(top)} /> : detail && <Tag word={detail.routes.length ? `No route at ${effortName(effort)}` : 'No route'} tone="plain" />}</p>
        {kept && <p role="status" className="mt-3 mb-0 rounded-lg bg-needs-bg px-4 py-3 text-[13px] text-needs">{kept.text} <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={() => readAgain(url)}>Try again</button></p>}
        <Benchmark e={e} effort={effort} detail={detail} failed={!!error} fx={fx} />
        <h3 className={H3}>Provider routes</h3>
        {!read && <div aria-busy="true"><p role="status" className={SAID}>Loading its routes…</p><div aria-hidden="true" className="flex flex-col gap-5 rounded-lg border border-border px-4 py-5">{[84, 70, 90, 62].map((w) => <Hold key={w} className="h-3.5" style={{ width: `${w}%` }} />)}</div></div>}
        {error && <Unanswered error={error}retry={() => readAgain(url)} />}
        {detail && <Routes detail={detail} m={m} effort={effort} order={order} fx={fx} />}
        <p className="mt-3 mb-0 flex gap-5 border-t border-border pt-4">
          <a href="/usage/subscriptions" className={LINK} onClick={to('/usage/subscriptions')}>View subscriptions</a>
          <a href="/models/sources" className={LINK} onClick={to('/models/sources')}>See the sources</a>
        </p>
      </section>
    </div>
  );
}
