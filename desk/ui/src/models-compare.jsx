// The Models Compare page (approved board compare): up to four models ticked in the catalogue, side by side, by their
// published benchmark results or by what desk's own work on them came to. The two are never mixed: a figure desk has
// not measured reads as unavailable, not as the benchmark's estimate.
import { useMemo } from 'react';
import { useRead } from './connection.jsx';
import { useKept } from './kept.js';
import { Unanswered } from './loading.jsx';
import { costText, creditsOf, effortName, harnessName, indexText, poundText } from './models-catalogue.js';
import { chartOf, costOf, deskOf, differsText, MAX_PICKED, monthText, paretoOf, perHundred, pickedEffort, pickedModel, PLOT, pointsOf, whyNoCost } from './models-compare.js';
import { BTN, CELL, chosen, CONTROL, GROUP, Notice, Sites, Sub, Table, Th } from './models-parts.jsx';
import { readAgain, readTrusted, readUrl } from './resources.js';
import { listed } from './words.js';

const FAILED = "desk can't compare these models.";
const tokens = (n) => (n >= 1e6 ? `${n / 1e6}m` : `${n / 1e3}k`);

function Rows({ items, rows }) {
  return rows.map(([label, of]) => (
    <tr key={label} data-metric={label}>
      <th scope="row" className={`${CELL} text-left font-normal`}>{label}</th>
      {items.map((i) => <td key={i.id} data-of={i.id} className={CELL}>{of(i)}</td>)}
    </tr>
  ));
}
// `versions` puts each one's benchmark version under its name, for when that is what keeps them apart.
const Side = ({ items, label, rows, versions = false }) => (
  <Table label={label} min="min-w-[640px]">
    <thead><tr><Th width="26%">Metric</Th>{items.map((i) => (
      <Th key={i.id} width={`${74 / items.length}%`} sub={[effortName(i.effort), harnessName(i.figures.harness), versions && (i.figures.version ? `v${i.figures.version}` : 'no version')].filter(Boolean).join(' · ')}>{i.model.release}</Th>
    ))}</tr></thead>
    <tbody><Rows items={items} rows={rows} /></tbody>
  </Table>
);

function Chart({ chart, label }) {
  const { w, h, left, right, top, bottom } = PLOT;
  const said = chart.points.map((p) => `${p.name}: ${poundText(p.gbp)}, coding index ${p.index}, ${p.minutes.toFixed(1)} minutes`).join('. ');
  return (
    <figure className="m-0 mt-4">
      <svg role="img" aria-label={`${label} against coding index. ${said}.`} data-chart="" viewBox={`0 0 ${w} ${h}`} className="block h-[190px] w-full fill-foreground text-xs">
        <path d={`M${left} ${top}V${bottom}H${right}`} fill="none" className="stroke-muted-fg" />
        <text x={left - 7} y={top + 6} textAnchor="end">{chart.y[1]}</text><text x={left - 7} y={bottom} textAnchor="end">{chart.y[0]}</text>
        <text x={left} y={bottom + 22} textAnchor="middle">£0</text><text x={(left + right) / 2} y={bottom + 22} textAnchor="middle">{label} · radius = elapsed minutes</text>
        <text x={right} y={bottom + 22} textAnchor="middle" data-axis="cost">£{chart.x[1].toFixed(2)}</text>
        {chart.points.map((p) => (
          <g key={p.id} data-point={p.id}><circle cx={p.cx} cy={p.cy} r={p.r} className="fill-focus" opacity="0.7" /><text x={p.label.x} y={p.label.y}>{p.name}</text></g>
        ))}
      </svg>
      {chart.left_out.length > 0 && <figcaption className="mt-1 text-xs text-muted-fg">Not on the chart, for want of a score, cost or time: {listed(chart.left_out)}.</figcaption>}
    </figure>
  );
}

// The cache assumption. Moving it puts the example task's cost in the table, the trade-off and the chart alike.
function CachePanel({ items, example, cost, setCost, cache, setCache, workers, setWorkers }) {
  const each = items.map((i) => costOf(i, { basis: 'example', cache }, null)).filter((n) => n != null);
  const between = (by) => { const [a, b] = [Math.min(...each), Math.max(...each)].map((n) => poundText(n * by)); return a === b ? a : `${a} to ${b}`; };
  const slider = 'flex items-center gap-2 text-xs text-muted-fg';
  return (
    <section aria-labelledby="compare-cache" data-cache="" className="mt-4 rounded-lg border border-border bg-subtle px-4 py-3.5 text-[13px]">
      <h3 id="compare-cache" className="m-0 mb-2 text-sm font-semibold">Cache sensitivity · example task</h3>
      <p className="m-0 mb-3 text-muted-fg">{tokens(example.input)} input · {tokens(example.output)} output · each model’s standard list price, with no request long enough for a higher one. No cache writes. Independent of published costs.</p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div role="group" aria-label="Cost shown" className={GROUP}>
          {[['published', 'Published cost'], ['example', 'Example task']].map(([id, label]) => <button key={id} type="button" aria-pressed={cost === id} onClick={() => setCost(id)} className={chosen(cost === id)}>{label}</button>)}
        </div>
        <label className={slider}>Cache hit <input type="range" min="0" max="100" value={cache} aria-valuetext={`${cache}%`} onChange={(e) => { setCache(Number(e.target.value)); setCost('example'); }} className="accent-focus" /></label>
        <label className={slider}>Workers <input type="range" min="1" max="8" value={workers} onChange={(e) => setWorkers(Number(e.target.value))} className="accent-focus" /></label>
        <output data-scenario="">{cache}% hits · {each.length ? `${between(1)} each · ${between(workers)} for ${workers} simultaneous` : 'no list price for these models'} · speed unknown</output>
      </div>
    </section>
  );
}

function Benchmark({ body, credits }) {
  const { items, fx, differs, example } = body;
  const [basis, setCost] = useKept('compare-cost', 'published');
  const [cache, setCache] = useKept('compare-cache', 50);
  const [workers, setWorkers] = useKept('compare-workers', 2);
  const cost = { basis, cache }, blocked = differs.length > 0, shown = basis === 'example';
  const points = pointsOf(items, cost, fx), pareto = paretoOf(points), chart = blocked ? null : chartOf(points);
  const money = (by, text) => (i) => { const n = costOf(i, cost, fx); return n == null ? <Sub>{whyNoCost(i, cost)}</Sub> : text ? text(n, i) : poundText(n * by); };
  const time = (of) => (i) => (i.figures.time_s == null ? '–' : of(i.figures.time_s));
  const label = shown ? `API / example task · ${cache}% cache` : 'API / attempt';
  const rows = [
    ['Coding index', (i) => (i.figures.measured ? indexText(i.figures) : 'Not measured')],
    ['Minutes / attempt', time((s) => (s / 60).toFixed(1))],
    ['Attempts / h · serial', time((s) => (3600 / s).toFixed(2))],
    [label, shown ? money(1) : (i) => (costOf(i, cost, fx) == null && i.figures.cost_micro == null ? <Sub>No API price</Sub> : costText(i.figures, fx))],
    ['Plan / attempt · est.', () => 'Not known'],
    [shown ? 'Example tasks / £100' : 'API attempts / £100', money(1, perHundred)],
    [`API for ${workers} at once`, money(workers)],
    ['Pareto · cost, score, time', (i) => { const p = pareto.get(i.id); return blocked ? 'Not ranked' : <>{p.word}{p.by && <Sub>by {p.by}</Sub>}</>; }],
  ];
  const rate = fx?.USD, caveat = !shown && items.some((i) => i.figures.cost_caveat);
  const priced = [...new Set(items.filter((i) => i.example?.gbp).map((i) => i.example.source?.attribution ?? 'desk’s own price list'))];
  return (
    <>
      {blocked && (
        <div role="status" data-differs="" className="mb-3 rounded-lg bg-needs-bg px-4 py-3.5 text-[13px] text-needs"><b className="font-semibold">These results can’t be ranked against each other:</b> {listed(differsText(differs))}.
          {' '}Each figure is as its source gives it, with no trade-off or chart.{differs.includes('version') && ' Choose one benchmark version to compare the models that share it.'}</div>
      )}
      <Side items={items} label="Benchmark comparison" rows={rows} versions={differs.includes('version')} />
      <p data-basis="" className="mt-3 mb-0 text-xs leading-[17px] text-muted-fg">
        {credits.length > 0 && <>Coding index, time and published cost from <Sites credits={credits} />. </>}
        {shown ? `Cost is an example task at standard list prices${priced.length ? ` from ${listed(priced)}` : ''}, ${cache}% of its input read from the cache` : 'Cost is the published API price of one benchmark attempt'}
        {rate ? `, at 1 USD = £${rate.gbp}` : ''}. Desk has no reading of what one attempt takes from a plan. An attempt is not a verified task.
        {caveat && ' * The source marks this cost with a caveat.'}
      </p>
      {chart && <Chart chart={chart} label={label} />}
      <CachePanel items={items} example={example} cost={basis} setCost={setCost} cache={cache} setCache={setCache} workers={workers} setWorkers={setWorkers} />
    </>
  );
}

const NO_RESULTS = { unreadable: 'Desk couldn’t read its own records of what ran.' };
function DeskTasks({ body, results }) {
  const { items, fx } = body, { state, month, min_attempts: min } = results.desk;
  const of = new Map(results.items.map((r) => [r.id, deskOf(r, min, fx)]));
  const cell = (k) => (i) => { const v = of.get(i.id)?.[k]; return v?.text && state === 'current' ? <>{v.text}{v.note && <Sub>{v.note}</Sub>}</> : <>Unavailable{state === 'current' && v && <Sub>{v.why}</Sub>}</>; };
  return (
    <>
      {state !== 'current' && <p role="status" data-no-results="" className="mt-0 mb-3 rounded-lg bg-needs-bg px-4 py-3.5 text-[13px] text-needs">{NO_RESULTS[state] ?? 'Desk hasn’t matched its past runs to these models yet.'}</p>}
      <Side items={items} label="Accepted Desk tasks" rows={[['Accepted / attempts', cell('accepted')], ['Verified / hour', cell('per_hour')], ['£ / acceptance', cell('each')], ['Per £100', cell('per_100')]]} />
      <p data-basis="" className="mt-3 mb-0 text-xs leading-[17px] text-muted-fg">
        Desk’s own runs on this computer in {monthText(month)}. A ticket counts only where desk knows every run of it used that model at that effort, and at least {min} attempts are needed for a rate.
        {' '}Cost is each plan’s fee, its unused part and failed work included, in pounds at the rate Benchmark uses. A range means some plan use went unread. An hour is an hour of running, summed over workers.
        {' '}Attempt estimates stay under Benchmark: they never stand in for a verified task.
      </p>
    </>
  );
}

const BASES = [['benchmark', 'Benchmark'], ['desk', 'Accepted Desk tasks']];
// A comparison's last answer stays, with when it was read, over a catalogue that can no longer be trusted.
const readSides = readTrusted(readUrl, (url) => url);
// What the page reads while it is `on`, held by the screen, whose notices and Refresh cover these reads as they do its
// own. `picks` are the ticked models still in `owner`'s catalogue `items`, compared in the catalogue's `order`.
export function useCompared({ on, picks, items, order, owner, again, get }) {
  const [basis, setBasis] = useKept('compare-basis', 'benchmark');
  const [wanted, setVersion] = useKept('compare-version', '');
  const versionOf = useMemo(() => new Map(picks.map((p) => [p, items.find((m) => m.id === pickedModel(p))?.efforts.find((e) => e.effort === pickedEffort(p))?.version ?? null])), [picks, items]);
  const versions = [...new Set(versionOf.values())].filter(Boolean).sort();
  const version = versions.includes(wanted) ? wanted : '';
  const ids = picks.filter((p) => !version || versionOf.get(p) === version);
  const url = on && ids.length ? `/api/compare?ids=${ids.map(encodeURIComponent).join(',')}&order=${order}&harness=any${owner ? `&owner=${encodeURIComponent(owner)}` : ''}` : null;
  const ownUrl = url && basis === 'desk' ? `${url}&basis=desk` : null;
  const sides = useRead(get, url, again, FAILED, { keep: true, read: readSides });
  const own = useRead(get, ownUrl, again, FAILED, { read: readSides });
  // The answer before stands in for a new one only while every model in it is still picked.
  const read = sides?.pending && !sides.body.items.every((i) => picks.includes(i.id)) ? null : sides;
  return { basis, setBasis, versions, version, setVersion, url, ownUrl, read, own };
}

export function Compare({ picks, basis, setBasis, versions, version, setVersion, url, ownUrl, read, own, go }) {
  const catalogue = (e) => { e.preventDefault(); go('/models'); };
  if (!picks.length) {
    return <Notice data-state="none-picked" title="No models picked yet" action={<button type="button" className={BTN} onClick={() => go('/models')}>Choose models</button>}>Tick up to {MAX_PICKED} models in the catalogue to see them side by side.</Notice>;
  }
  const waiting = (what) => <p role="status" className="m-0 text-[13px] text-muted-fg">{what}</p>;
  const wrong = (r) => r?.error ?? (r?.body?.state === 'unreadable' ? 'Desk can’t read its model catalogue, so it can’t compare these models.' : null);
  const failed = wrong(read) ? [wrong(read), url] : wrong(own) ? [wrong(own), ownUrl] : null;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[13px]">
        <h2 className="m-0 text-[17px] font-semibold tracking-tight">Compare routes</h2>
        <a href="/models" onClick={catalogue} className="font-medium text-focus">Edit selection · up to {MAX_PICKED}</a>
        <select aria-label="Comparison basis" value={basis} onChange={(e) => setBasis(e.target.value)} className={`${CONTROL} ml-auto font-medium`}>{BASES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <select aria-label="Benchmark version" value={version} onChange={(e) => setVersion(e.target.value)} className={`${CONTROL} font-medium`}><option value="">All versions</option>{versions.map((v) => <option key={v}>{v}</option>)}</select>
      </div>
      {failed ? <Unanswered error={failed[0]} retry={() => readAgain(failed[1])} />
        : !read ? waiting('Loading the comparison…')
          : basis === 'benchmark' ? <Benchmark body={read.body} credits={creditsOf(read.body.items.map((i) => i.figures.source))} />
            : own ? <DeskTasks body={read.body} results={own.body} /> : waiting('Reading desk’s own results…')}
    </>
  );
}
