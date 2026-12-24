// My performance (/models/performance, the approved v3 boards "performance" and "small"): what your own attempts
// came to in one month, read from GET /api/performance. The server counts, filters and withholds; the window only
// says it. A cohort or a route with too few attempts has no figures in the answer, so none can be drawn or ranked,
// and no published score is on this page: those are the Catalogue's.
import { useRead } from './connection.jsx';
import { useKept } from './kept.js';
import { Hold } from './loading.jsx';
import { costText, effortName, harnessName, providerName, round } from './models-catalogue.js';
import { BTN, CELL, CONTROL, Notice, Sub, Table, Th } from './models-parts.jsx';
import { readPages } from './resources.js';
import { queueName } from './routes.js';
import { listed, plural } from './words.js';

export const PERFORMANCE = '/models/performance';

// ---- the filters ---------------------------------------------------------------------------------------
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const SIZE = { XS: 'Very small', S: 'Small', M: 'Medium', L: 'Large', XL: 'Very large', unknown: 'Not sized' };
const FILTERS = [
  { id: 'month', label: 'Month', name: monthName },
  { id: 'activity', label: 'Activity', name: (v) => ({ build: 'Build', review: 'Review' })[v] },
  { id: 'host', label: 'Host', all: 'All hosts', name: (v) => ({ mac: 'This Mac', cloud: 'Cloud' })[v] },
  { id: 'repo', label: 'Repo', all: 'All repos', name: (v) => queueName(v) },
  { id: 'size', label: 'Complexity', all: 'Any complexity', name: (v) => SIZE[v] },
  { id: 'harness', label: 'Harness', all: 'All harnesses', name: (v) => harnessName(v) },
  { id: 'effort', label: 'Effort', all: 'All efforts', name: (v) => effortName(v === 'unknown' ? null : v) },
];
const NARROWS = FILTERS.filter((f) => f.all);

// What the page reads, while it is `on`: { url, read, filters, setFilters }. Every read names `owner`, the one the window
// is open for (undefined until it knows, null where none is set), and an answer for another is never drawn.
export function usePerformance(get, on, again, owner) {
  const [filters, setFilters] = useKept('performance-filters', {});
  const query = new URLSearchParams(Object.entries({ owner, ...filters }).filter(([, v]) => v)).toString();
  const url = on && owner !== undefined ? `/api/performance${query ? `?${query}` : ''}` : null;
  const read = useRead(get, url, again, "desk can't read your results.", { read: readPages, keep: true });
  return { url, read: read?.body && read.body.filters.owner !== owner ? null : read, filters, setFilters };
}
// Whether `body` answers the filters now chosen, not the ones before.
const answers = (body, filters) => FILTERS.every((f) => (f.all ? (filters[f.id] || null) === body.filters[f.id] : !filters[f.id] || filters[f.id] === body.filters[f.id]));

function Filters({ body, filters, setFilters }) {
  return FILTERS.map((f) => {
    const value = filters[f.id] || (f.all ? '' : body.filters[f.id] ?? '');
    const options = body.options[f.id].concat(value && !body.options[f.id].includes(value) ? value : []);
    return (
      <select key={f.id} aria-label={f.label} value={value} onChange={(e) => setFilters({ ...filters, [f.id]: e.target.value })} className={`${CONTROL} max-w-44 font-medium`}>
        {f.all && <option value="">{f.all}</option>}{options.map((o) => <option key={o} value={o}>{f.name(o)}</option>)}
      </select>
    );
  });
}

// ---- figures -------------------------------------------------------------------------------------------
const HOUR = 3_600_000;
const percent = (n) => `${Math.round(n * 100)}%`;
const between = ([lo, hi]) => `${Math.round(lo * 100)}–${percent(hi)}`;
const timeText = (ms) => (ms >= HOUR ? `${round(ms / HOUR)} h` : `${Math.round(ms / 60_000)} min`);
const least = (text, missing) => (missing ? `${text} or more` : text);
const orNone = ({ value, missing }, text) => (value == null ? 'Not recorded' : least(text(value), missing));
const money = (micro, fx) => costText({ cost_micro: micro, currency: 'USD' }, fx);
// What `spend` was over `n`, by the plan's share where `planned`, else at API prices.
function spendText(spend, planned, fx, n = 1) {
  if (!n) return '–';
  if (!planned) return orNone(spend.api, (v) => money(v / n, fx));
  const [low, high] = [money(spend.plan.low / n, fx), money(spend.plan.high / n, fx)];
  return low === high ? low : `${low}–${high}`;
}
const perHour = ({ accepted, elapsed_ms: { value, missing } }) => (value > 0 && !missing ? (accepted / (value / HOUR)).toFixed(1) : null);

const OUTCOME = {
  accepted: 'Passed on exact head', review: 'Review findings · reworked', checks: 'Check failure · reworked', conflict: 'Merge conflict · reworked', base: 'Base moved · reworked',
  again: 'Started again', parked: 'Parked for an answer', usage_limit: 'Stopped at a usage limit', machine: 'Stopped with the Mac', outage: 'Start refused', died: 'Session ended early', stopped: 'Stopped by Desk', failed: 'Failed',
};
const PLAN_WHY = {
  month_not_over: 'the month isn’t over', fee_not_entered: 'a plan’s fee isn’t entered', too_few_readings: 'a plan has too few readings', run_use_unread: 'some runs’ plan use wasn’t read',
  no_measured_use: 'no plan use was measured', pool_unknown: 'the plan of some runs isn’t known',
};

const Card = ({ value, children }) => (
  <div className="flex flex-col-reverse justify-end rounded-lg border border-border px-4 py-3.5">
    <dt className="text-[13px]">{children}</dt><dd className="m-0 text-[26px] leading-[38px] font-semibold tracking-tight tabular-nums">{value}</dd>
  </div>
);
const NUMBER = `${CELL} text-right`;

function Outcomes({ result, planned, fx }) {
  return (
    <Table label="How the attempts ended" min="min-w-[560px]">
      <thead><tr><Th width="34%">Outcome</Th><Th right>Attempts</Th><Th right>Active time</Th><Th right>{planned ? 'Allocated spend' : 'Spend at API prices'}</Th></tr></thead>
      <tbody>{result.outcomes.map((o) => (
        <tr key={o.outcome} data-outcome={o.outcome}>
          <th scope="row" className={`${CELL} text-left font-normal`}>{OUTCOME[o.outcome] ?? o.outcome}</th>
          <td className={NUMBER}>{o.attempts}</td><td className={NUMBER}>{orNone(o.active_ms, timeText)}</td><td className={NUMBER}>{spendText(o.spend, planned, fx)}</td>
        </tr>
      ))}</tbody>
    </Table>
  );
}

const routeName = (r) => `${r.release ?? 'Model not recorded'}${r.effort ? ` ${effortName(r.effort)}` : ''}`;
const routeVia = (r) => `${providerName(r.provider)} via ${harnessName(r.harness)}`;
function Routes({ items, fx }) {
  // One basis for the whole column, so no route is set against another on a different one.
  const planned = items.every((r) => !r.result || r.result.spend.plan);
  return (
    <>
      <h2 className="mt-6 mb-3 text-[17px] font-semibold tracking-tight">By route</h2>
      <Table label="Accepted work by route" min="min-w-[680px]">
        <thead><tr>
          <Th width="32%" sub="As the attempt started">Route</Th><Th right>Accepted / attempts</Th><Th right sub="95% interval">Accepted</Th><Th right sub={planned ? 'Allocated' : 'At API prices'}>Per acceptance</Th><Th right>Accepted / h</Th>
        </tr></thead>
        <tbody>{items.map((r) => (
          <tr key={r.id} data-route={r.id}>
            <th scope="row" className={`${CELL} text-left font-medium`}>{routeName(r)}<Sub>{routeVia(r)}</Sub></th>
            {r.result ? (
              <>
                <td className={NUMBER}>{r.result.accepted} / {r.attempts}</td><td className={NUMBER}>{percent(r.result.rate)}<Sub>{between(r.result.interval)}</Sub></td>
                <td className={NUMBER}>{spendText(r.result.spend, planned, fx, r.result.accepted)}</td><td className={NUMBER}>{perHour(r.result) ?? '–'}</td>
              </>
            ) : <td colSpan={4} className={`${CELL} text-muted-fg`}>Not enough evidence · {r.attempts} of {plural(r.needed, 'attempt')}</td>}
          </tr>
        ))}</tbody>
      </Table>
    </>
  );
}

const unsettled = ({ open, unverified }) => [open && `${open} still open`, unverified && `${unverified} without full evidence`].filter(Boolean);
const uncounted = (c) => { const xs = unsettled(c); return xs.length ? `Not counted: ${listed(xs)}.` : ''; };

function Results({ body, go }) {
  const { cohort, items, fx } = body, { result } = cohort, planned = !!result.spend.plan;
  const hours = result.elapsed_ms.value, rate = fx.USD.gbp;
  const why = result.plan_why.map((w) => PLAN_WHY[w] ?? w);
  return (
    <>
      <dl className="mt-0 mb-3.5 grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3.5">
        <Card value={`${result.accepted} / ${cohort.attempts}`}>Unique acceptances / attempts</Card>
        <Card value={percent(result.rate)}>95% Wilson interval · {between(result.interval)}</Card>
        <Card value={spendText(result.spend, planned, fx, result.accepted)}>{planned ? 'Allocated per acceptance' : 'Per acceptance at API prices'}</Card>
        <Card value={perHour(result) ? `${perHour(result)} / h` : '–'}>{hours == null ? 'Elapsed time not recorded' : `${least(round(hours / HOUR), result.elapsed_ms.missing)} elapsed hours`}</Card>
      </dl>
      <Outcomes result={result} planned={planned} fx={fx} />
      <div data-notes="" className="mt-3 flex flex-col gap-2 text-[13px] text-muted-fg">
        <p className="m-0">{plural(result.accepted, 'ticket')} accepted · {result.retried} after a retry. Each attempt includes its checks and self-review; a fix sent back is another attempt. {uncounted(cohort) || 'No open outcomes.'} {cohort.unverified > 0 && 'One without full evidence that led to an acceptance still adds its spend and time. '}The interval treats attempts as independent, so retries may widen it.</p>
        <p className="m-0">{planned ? 'Allocated spend is each attempt’s share of its plan’s monthly fee.' : `Spend is what the tokens would cost at API prices, not what your plan charges${why.length ? `: the plan’s share isn’t known because ${listed(why)}` : ''}.`} Converted at 1 USD = £{rate}.</p>
        <p className="m-0">Published scores use other harnesses and another cost basis, so none is counted here. <a href="/models" onClick={(e) => { e.preventDefault(); go('/models'); }} className="font-medium text-focus">See them in the Catalogue →</a></p>
      </div>
      {items.length > 1 && <Routes items={items} fx={fx} />}
    </>
  );
}

function TooFew({ cohort, narrowed, clear }) {
  return (
    <div role="status" data-state="too-few" className="flex flex-wrap items-center gap-x-3 gap-y-2.5 rounded-lg border border-border bg-subtle px-4 py-3.5 text-[13px]">
      <span>Not enough evidence · {cohort.attempts ? plural(cohort.attempts, 'attempt') : 'No matching attempts'}. At least {cohort.needed} attempts are required. {uncounted(cohort)} {narrowed ? 'Choose fewer filters or another month.' : 'Choose another month or activity.'}</span>
      {narrowed && <button type="button" className={BTN} onClick={clear}>Clear filters</button>}
    </div>
  );
}

// ---- the page ------------------------------------------------------------------------------------------
const Loading = () => (
  <div aria-busy="true">
    <p role="status" className="m-0 mb-3 text-[13px] text-muted-fg">Loading your results…</p>
    <div aria-hidden="true" className="flex flex-col gap-6 rounded-lg border border-border px-4 py-[22px]">{[88, 74, 82, 70].map((w) => <Hold key={w} className="h-3.5" style={{ width: `${w}%` }} />)}</div>
  </div>
);
const NOTHING = {
  owner_unset: ['Desk doesn’t know whose results to show', 'This Mac holds models for more than one owner. Write the owner’s name in ~/.config/desk/models-owner.'],
  absent: ['Desk doesn’t know which repos are yours', 'It shows only the repos named for you when the usage ledger is matched to your models (models-store.mjs migrate). None are named yet.'],
  reversed: ['Your results are on hold', 'The match between the usage ledger and your models was rolled back, so no attempt counts as accepted until it is applied again.'],
  unreadable: ['Desk can’t read which repos are yours', 'The saved match between the usage ledger and your models doesn’t check out, so Desk shows no results from it.'],
};

export function Performance({ page: { read, filters, setFilters }, go }) {
  const narrowed = NARROWS.some((f) => filters[f.id]);
  const clear = () => setFilters(Object.fromEntries(Object.entries(filters).filter(([id]) => !NARROWS.some((f) => f.id === id))));
  // A filter kept from before may name a repo that is no longer yours.
  if (read?.error) return narrowed ? <button type="button" className={`${BTN} mt-3 self-start`} onClick={clear}>Clear filters</button> : null;
  const body = read?.body;
  if (!body) return <Loading />;
  if (NOTHING[body.state]) return <Notice data-state={body.state} title={NOTHING[body.state][0]}>{NOTHING[body.state][1]}</Notice>;
  if (!body.options.month.length) return <Notice data-state="empty" title="No attempts recorded yet">Results appear here once a worker on one of your repos has finished.</Notice>;
  const { cohort, items } = body, { month, repo, size } = body.filters;
  const about = [monthName(month), repo ? queueName(repo) : body.options.repo.length === 1 ? queueName(body.options.repo[0]) : 'all repos', size && `${SIZE[size].toLowerCase()} complexity`, items.length === 1 && `${routeName(items[0])} · ${routeVia(items[0])}`];
  return (
    <>
      <div className="mt-3.5 mb-3.5 flex flex-wrap items-center gap-[9px]">
        <h2 className="m-0 mr-auto text-[17px] font-semibold tracking-tight">Verified outcomes</h2>
        <Filters body={body} filters={filters} setFilters={setFilters} />
      </div>
      {!answers(body, filters) ? <Loading /> : (
        <>
          <p data-about="" className="mt-0 mb-3 text-[13px] text-muted-fg">{about.filter(Boolean).join(' · ')}</p>
          {cohort.result ? <Results body={body} go={go} /> : <TooFew cohort={cohort} narrowed={narrowed} clear={clear} />}
        </>
      )}
    </>
  );
}
