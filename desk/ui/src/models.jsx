// The Models screen (approved boards catalogue-v4): one catalogue in three views, Ranked (/models), Effort levels
// (/models/efforts) and 8 local agents (/models/local), and where its figures come from, the source registry
// (/models/sources, board v3 `sources`). Read from GET /api/models and GET /api/sources, again whenever the change
// stream says another revision is in force or a source was read. The server ranks and judges; the window only chooses among its rows
// (models-catalogue.js), so a model with no rank never gets one here. A tab or button of a screen Desk
// does not have yet (Compare, Routing & capacity, My performance) is not drawn.
//
// What is wrong with a source, a plan's quota or a route is said over every view (Feed), with what to do next. Refresh
// reads again what Desk has saved and nothing else: no read here asks a provider, runs a model or changes a subscription.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRead } from './connection.jsx';
import { Icon } from './icons.jsx';
import { useKept } from './kept.js';
import { Hold, ResourceStamp, Unanswered } from './loading.jsx';
import {
  activeFilters, byEffort, costText, creditsOf, daysOld, eachText, effortName, EFFORTS, effortWhy, FIELDS, indexText, inScope, limitsOf, linkOf, localBrief, localSaid, memoryText, nameAt,
  OLD_DAYS, optionsOf, pickOf, pickWhy, planNames, readText, rowsOf, runsOn, SCOPE_SAID, SCOPES, scoreText, timeText, verdictOf,
} from './models-catalogue.js';
import { ageText, beforeCommand, commandOf, keptNotice, limitNotices, methodOf, nextCheck, recoveredText, sourceName, sourceNotice, statusOf, STATUS_WORD } from './models-sources.js';
import { readAgain, readFailed, readPages, readTrusted } from './resources.js';
import { Button, useDialog } from './system.jsx';
import { useNow } from './usage-figures.js';
import { listed, plural } from './words.js';

const VIEWS = [['ranked', '/models', 'Ranked'], ['efforts', '/models/efforts', 'Effort levels'], ['local', '/models/local', '8 local agents']];
const REGISTRY = '/models/sources';
const viewOf = (path) => (path === REGISTRY ? 'sources' : VIEWS.find(([, to]) => to === path)?.[0] ?? 'ranked');
const ORDERS = [['balance', 'Balanced', 'Best balance'], ['quality', 'Best quality', 'Best quality'], ['cost', 'Lowest cost', 'Best on a budget'], ['speed', 'Fastest', 'Best for speed']];
// Every harness together: the index scores each model in one of its own, and each row says which. Each url names its owner,
// so nothing kept of one owner's is ever drawn as another's.
const urlOf = (query, owner) => `/api/models?${query}&harness=any&limit=200${owner ? `&owner=${encodeURIComponent(owner)}` : ''}`;
const sourcesOf = (owner) => `/api/sources${owner ? `?owner=${encodeURIComponent(owner)}` : ''}`;
// The catalogue in whichever order it is asked for: another order's copy stands in for one that cannot be read.
const readList = readTrusted(readPages, (url) => url.replace(/([?&]order=)[^&]*/, '$1'));
const MAX_PICKED = 4;
// The rows drawn at first, and added by Show more: a search over thousands never draws them all.
const ROWS = 40;

const CONTROL = 'h-[33px] rounded-md border border-border bg-background px-2.5 text-[13px] text-foreground';
const BTN = `${CONTROL} inline-flex shrink-0 items-center px-3 font-medium hover:bg-muted disabled:opacity-50`;
const GROUP = 'flex flex-wrap gap-1 rounded-lg border border-border bg-subtle p-[3px]';
const CHOICE = 'inline-flex min-h-[31px] items-center rounded-md px-3 text-[13px] font-medium no-underline';
const chosen = (on) => `${CHOICE} ${on ? 'bg-primary text-primary-fg' : 'text-foreground hover:bg-muted'}`;
const TAG = { good: 'bg-done-bg text-done', warn: 'bg-needs-bg text-needs', plain: 'bg-subtle text-muted-fg', none: 'text-muted-fg' };
const Tag = ({ word, tone }) => <span data-verdict="" className={`inline-block rounded-[5px] px-[7px] py-0.5 text-xs leading-[17px] font-medium whitespace-nowrap ${TAG[tone]}`}>{word}</span>;
const Sub = ({ children }) => <span className="block text-xs leading-[17px] font-normal text-muted-fg">{children}</span>;

// ---- the tables ----------------------------------------------------------------------------------------
// It scrolls inside itself, both ways, so its header stays in sight at any width; a focused row is kept clear of
// that header.
function Table({ label, min, children }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} data-table="" className="max-h-[max(20rem,calc(100dvh-7rem))] scroll-pt-28 overflow-auto rounded-lg border border-border">
      <table className={`w-full border-separate border-spacing-0 text-[13px] leading-[19px] tabular-nums [&_tbody>tr:last-child>*]:border-b-0 ${min}`}>{children}</table>
    </div>
  );
}
const Th = ({ width, right = false, sub, children }) => (
  <th scope="col" style={{ width }} className={`sticky top-0 z-10 border-b border-border bg-subtle p-2.5 align-bottom font-medium ${right ? 'text-right' : 'text-left'}`}>{children}{sub && <Sub>{sub}</Sub>}</th>
);
const CELL = 'border-b border-border px-2.5 py-[11px]';
const FIGURE = `${CELL} text-right text-[15px]`;

function Bar({ parts, className = '' }) {
  return (
    <span aria-hidden="true" className={`flex overflow-hidden rounded-full bg-border ${className}`}>
      {parts.map(([tone, share]) => <span key={tone} className={tone} style={{ width: `${Math.max(0, Math.min(100, share))}%` }} />)}
    </span>
  );
}

// ---- what every view shares ----------------------------------------------------------------------------
function Site({ name, site }) {
  const to = linkOf(site);
  if (!to) return name;
  return <a href={to} title="Opens in your browser" className="text-focus underline underline-offset-2" onClick={(e) => { e.preventDefault(); window.desk?.openExternal?.(to); }}>{name}</a>;
}
const Sites = ({ credits }) => credits.map((c, i) => <span key={c.site}>{i > 0 && (i === credits.length - 1 ? ' and ' : ', ')}<Site {...c} /></span>);
const indexCredits = (items) => creditsOf(items.flatMap((m) => m.efforts.map((e) => e.source)));

// Memoised, as the pick is: both read every model, which a keystroke in the search changes nothing of.
const Credit = memo(function Credit({ body, children }) {
  const { ranking, items, fx } = body;
  const rate = fx?.[ranking.currency];
  const caveats = creditsOf(items.flatMap((m) => m.efforts.filter((e) => e.cost_caveat).map((e) => e.source)));
  return (
    <p data-credit="" className="mt-3 mb-0 text-xs leading-[17px] text-muted-fg">
      Coding index{ranking.version ? ` v${ranking.version.replace(/^v/i, '')}` : ''}, cost and time from <Sites credits={indexCredits(items)} />. Cost is the API price
      {rate ? ` at 1 ${ranking.currency} = £${rate.gbp}, the rate on ${readText(rate.as_of).split(',')[0]}` : ''}, not what your plan charges. {children}
      {caveats.length > 0 && ` * ${listed(caveats.map((c) => c.name))} marks this cost with a caveat.`}
    </p>
  );
});

function Notice({ title, children, action = null, ...data }) {
  return (
    <section {...data} className="rounded-lg border border-border bg-subtle px-5 py-15 text-center">
      <h2 className="m-0 mb-1.5 text-[17px] font-semibold tracking-tight">{title}</h2>
      <p className="mx-auto my-0 max-w-[46ch] text-[13px] text-muted-fg">{children}</p>
      {action && <div className="mt-3.5">{action}</div>}
    </section>
  );
}

const BARS = [92, 78, 86, 70, 88, 74, 82];
function Loading({ what = 'model scores' }) {
  return (
    <div aria-busy="true">
      <p role="status" className="m-0 mb-3 text-[13px] text-muted-fg">Loading {what}…</p>
      <div aria-hidden="true" className="mb-[18px] h-[109px] rounded-lg border border-border bg-subtle" />
      <div aria-hidden="true" className="flex flex-col gap-6 rounded-lg border border-border px-4 py-[22px]">{BARS.map((w) => <Hold key={w} className="h-3.5" style={{ width: `${w}%` }} />)}</div>
    </div>
  );
}

// Why there is nothing to rank, or null where there is something.
function nothing(body, ranked) {
  if (body.state === 'unreadable') return <Notice data-state="unreadable" title="Desk can’t read its model catalogue">The saved catalogue doesn’t match its own record, so Desk ranks nothing and shows no model as one you can run.</Notice>;
  if (body.state === 'owner_unset') return <Notice data-state="owner_unset" title="Desk doesn’t know whose models to show">This Mac holds models for more than one owner. Write the owner’s name in ~/.config/desk/models-owner.</Notice>;
  if (ranked && !body.items.some((m) => m.rank != null)) return <Notice data-state="no-scores" title="No coding scores yet">Desk can’t rank models until a set of Artificial Analysis scores has been imported.</Notice>;
  return null;
}

// ---- Ranked --------------------------------------------------------------------------------------------
const Pick = memo(function Pick({ m, order, scope, items, fx }) {
  const best = m.efforts[0];
  return (
    <section aria-live="polite" data-pick={m.id} className="mb-[18px] flex flex-wrap items-center gap-x-8 gap-y-[18px] rounded-lg bg-primary px-5 py-[18px] text-[13px] text-primary-fg">
      <div className="flex-[1_1_320px]">
        <div className="font-medium">{ORDERS.find(([id]) => id === order)[2]}{SCOPE_SAID[scope]}</div>
        <h2 className="mt-0.5 mb-1 text-[26px] leading-[30px] font-semibold tracking-tight">{nameAt(m, best, ' at ')}</h2>
        <div>{pickWhy(best, items)}</div>
      </div>
      <dl className="m-0 flex flex-wrap gap-x-6 gap-y-3.5">
        {[['Coding index', indexText(best)], ['Cost per task', costText(best, fx)], ['Time per task', timeText(best)]].map(([label, value]) => (
          <div key={label} className="flex min-w-23 flex-col-reverse justify-end">
            <dt className="text-xs">{label}</dt><dd className="m-0 text-[26px] leading-[30px] font-semibold tracking-tight tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
});

// One with no score has no bar either: an empty one would read as a score of nothing.
function Score({ e }) {
  if (e?.score == null) return <span className="text-xs text-muted-fg">{scoreText(e)}</span>;
  return <div className="flex items-center gap-[9px]"><span className="w-6 font-semibold">{scoreText(e)}</span><Bar className="h-1.5 flex-1" parts={[['bg-bar', Math.max(2, e.score)]]} /></div>;
}
function Figures({ e, fx, strong = false }) {
  if (!e?.measured) return <><td className={`${CELL} text-right text-xs text-muted-fg`}>Not measured</td><td className={FIGURE}>–</td><td className={FIGURE}>–</td></>;
  return <><td className={`${FIGURE} ${strong ? 'font-semibold' : ''}`}>{indexText(e)}</td><td className={FIGURE}>{costText(e, fx)}</td><td className={FIGURE}>{timeText(e)}</td></>;
}

// Drawn again only when something of its own changes, so a keystroke draws the rows it brings in and no others.
const ModelRows = memo(function ModelRows({ m, best, efforts, local, fx, isPick, picked, full, onPick, open, onOpen }) {
  const { on, note } = runsOn(m, best);
  const brief = localBrief(m, local);
  const several = efforts.length > 1;
  const tint = isPick ? 'bg-pick' : 'bg-background';
  return (
    <>
      <tr data-row={m.id} data-picked={picked ? '' : undefined} className={tint}>
        <th scope="row" className={`${CELL} text-left font-normal`}>
          <div className="flex items-center gap-2.5">
            <input type="checkbox" checked={picked} disabled={!picked && full} onChange={() => onPick(m.id)} aria-label={`Compare ${m.release}`}
              title={!picked && full ? `Up to ${MAX_PICKED} models can be compared` : undefined} className="m-0 size-4 shrink-0 accent-focus" />
            <div className="min-w-0 flex-1"><div className="font-semibold">{nameAt(m, best?.measured ? best : null)}</div><Sub>{m.publisher}{m.desk_default && m.desk_default === best?.effort ? ' · Desk default' : ''}</Sub></div>
            {several && (
              <button type="button" onClick={() => onOpen(m.id)} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} efforts for ${m.release}`}
                className="min-h-7 shrink-0 rounded-md border border-border bg-background px-[9px] text-xs text-foreground hover:bg-muted">{open ? 'Hide efforts' : `${efforts.length} efforts`}</button>
            )}
          </div>
        </th>
        <td className={CELL}><Score e={best} /></td>
        <Figures e={best} fx={fx} strong />
        <td className={CELL} data-runs-on="">{on}{note && <Sub>{note}</Sub>}
          {limitsOf(m).map((l) => <div key={l.id} data-limit={l.id} className="mt-1"><Tag word={l.word} tone="warn" />{l.note && <Sub>{l.note}</Sub>}</div>)}</td>
        <td className={CELL} data-local=""><Tag word={brief.word} tone={brief.tone} />{brief.note && <Sub>{brief.note}</Sub>}</td>
      </tr>
      {several && open && efforts.filter((e) => e !== best).sort(byEffort).map((e) => (
        <tr key={e.effort} data-effort={e.effort ?? ''} className="bg-subtle">
          <th scope="row" className={`${CELL} pl-9 text-left font-normal`}><span className="sr-only">{m.release} at </span>{effortName(e.effort)}</th>
          <td className={CELL}><Score e={e} /></td>
          <Figures e={e} fx={fx} />
          <td className={CELL} /><td className={CELL} />
        </tr>
      ))}
    </>
  );
});

// The filter panel: every field one of the models has a value for, met together.
function FilterPanel({ items, filters, now, onApply, onClose }) {
  const [draft, setDraft] = useState(filters);
  const [box, backdrop] = useDialog('select', onClose);
  const fields = useMemo(() => FIELDS.map((f) => ({ ...f, options: optionsOf(f, items, now) })).filter((f) => f.options.length), [items]);
  const set = (id, value) => setDraft((d) => ({ ...d, [id]: value }));
  return (
    <div {...backdrop} className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-6">
      <form ref={box} role="dialog" aria-modal="true" aria-labelledby="models-filter-title" onSubmit={(e) => { e.preventDefault(); onApply(Object.fromEntries(activeFilters(draft))); }}
        className="flex max-h-full w-[640px] max-w-full flex-col gap-3.5 overflow-auto rounded-[10px] border border-border bg-popover px-6 py-5 text-foreground shadow-lg">
        <div className="flex items-start"><h2 id="models-filter-title" className="m-0 text-base font-semibold tracking-tight">Filter catalogue</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="ml-auto size-7 rounded-md text-muted-fg hover:bg-muted">✕</button></div>
        <p className="m-0 text-[13px] text-muted-fg">Filters combine: a model is shown when one of its routes and one of its efforts meet them all.</p>
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          {fields.map((f) => (
            <label key={f.id} className="flex min-w-0 flex-col gap-1 text-xs font-medium">{f.label}
              <select value={draft[f.id] ?? ''} onChange={(e) => set(f.id, e.target.value)} className={`${CONTROL} w-full font-normal`}>
                <option value="">All</option>{f.options.map((o) => <option key={o}>{o}</option>)}
              </select>
            </label>
          ))}
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium">Most API £ a task
            <input type="number" min="0" step="0.01" value={draft.max ?? ''} onChange={(e) => set('max', e.target.value)} className={`${CONTROL} w-full font-normal`} />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDraft({})}>Clear filters</Button>
          <Button variant="primary" type="submit">Show matches</Button>
        </div>
      </form>
    </div>
  );
}

// `localWhy` is why the local results are not to hand, null once they are.
function Ranked({ body, local, localWhy, now, order, setOrder }) {
  const { items, fx, ranking } = body;
  const [scope, setScope] = useKept('models-scope', 'mine');
  const [query, setQuery] = useKept('models-query', '');
  const [filters, setFilters] = useKept('models-filters', {});
  const [picked, setPicked] = useKept('models-picked', []);
  const [comparing, setComparing] = useKept('models-comparing', false);
  // The model whose efforts are open: null for the pick's until one is chosen, '' for none.
  const [opened, setOpened] = useKept('models-open', null);
  const [panel, setPanel] = useState(false);
  const [most, setMost] = useState(ROWS);
  useEffect(() => { setMost(ROWS); }, [scope, query, filters, order, comparing]);
  const held = useMemo(() => { const ids = new Set(items.map((m) => m.id)); return picked.filter((id) => ids.has(id)); }, [items, picked]);
  const only = comparing && held.length > 0;
  const among = useMemo(() => inScope(items, scope, local), [items, scope, local]);
  const rows = useMemo(() => (only ? rowsOf(items.filter((m) => held.includes(m.id))) : rowsOf(among, { query, filters, fx, now })), [items, among, only, held, query, filters, fx]);
  const pick = useMemo(() => pickOf(among, scope), [among, scope]);
  const open = opened ?? pick?.id;
  const active = activeFilters(filters).length;
  // With none ticked there is nothing to compare, so the first tick starts over with every row in sight.
  const toggle = useCallback((id) => { if (!held.length) setComparing(false); setPicked(held.includes(id) ? held.filter((x) => x !== id) : [...held, id]); }, [held]);
  const unfold = useCallback((id) => setOpened(open === id ? '' : id), [open]);
  const clear = () => { setQuery(''); setFilters({}); };
  return (
    <>
      {pick && <Pick m={pick} order={ranking.order} scope={scope} items={items} fx={fx} />}
      <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-2.5 text-[13px]">
        <input type="search" aria-label="Find a model" placeholder="Find a model" value={query} onChange={(e) => setQuery(e.target.value)} className={`${CONTROL} w-50 placeholder:text-muted-fg`} />
        <select aria-label="Which models" value={scope} onChange={(e) => setScope(e.target.value)} className={`${CONTROL} font-medium`}>{SCOPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <button type="button" data-place="filters" aria-haspopup="dialog" onClick={() => setPanel(true)} className={BTN}>Filters{active > 0 && ` (${active})`}</button>
        <span role="status" data-count="" className="text-muted-fg">{plural(rows.length, 'model')}</span>
        <button type="button" data-place="compare" aria-pressed={only} disabled={!held.length} title={held.length ? undefined : 'Tick the models to compare'} onClick={() => setComparing(!only)}
          className={`${BTN} ml-auto ${only ? 'bg-muted' : ''}`}>Compare ({held.length})</button>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2.5 text-[13px]">
        <span id="models-rank-by" className="font-medium">Rank by</span>
        <div role="group" aria-labelledby="models-rank-by" className={GROUP}>
          {ORDERS.map(([id, label]) => <button key={id} type="button" aria-pressed={order === id} onClick={() => setOrder(id)} className={chosen(order === id)}>{label}</button>)}
        </div>
        <span data-weights="" className="text-muted-fg">Coding {ranking.weights.coding_index}%, cost {ranking.weights.cost}%, time {ranking.weights.time}%</span>
      </div>
      {rows.length > 0 ? (
        <Table label="Models, best first" min="min-w-[780px] min-[1200px]:min-w-[900px]">
          <thead><tr>
            <Th width="31%" sub="Each model at its best effort">Model and effort</Th><Th width="11%" sub="Out of 100">Balance</Th>
            <Th width="11%" right sub="Higher is better">Coding index</Th><Th width="11%" right sub="Lower is better">Cost per task</Th><Th width="11%" right sub="Lower is better">Time per task</Th>
            <Th width="12%" sub="Your plan">Runs on</Th><Th width="13%" sub="256 GB Mac">8 local agents</Th>
          </tr></thead>
          <tbody>{rows.slice(0, most).map(({ m, best, efforts }) => (
            <ModelRows key={m.id} m={m} best={best} efforts={efforts} fx={fx} local={local.get(m.id)} isPick={m === pick} picked={held.includes(m.id)} full={held.length >= MAX_PICKED}
              onPick={toggle} open={open === m.id} onOpen={unfold} />
          ))}</tbody>
        </Table>
      ) : among.length > 0
        ? <Notice data-state="no-match" title="No models match" action={<button type="button" className={BTN} onClick={clear}>Clear search and filters</button>}>Nothing in {SCOPES.find(([id]) => id === scope)[1]} meets the search and filters together.</Notice>
        : <Notice data-state="empty" title={scope === 'mine' ? 'No model is ready to run' : 'No models here'} action={scope !== 'all' && <button type="button" className={BTN} onClick={() => setScope('all')}>Show all measured models</button>}>
          {scope === 'mine' ? 'None of these models is covered by a subscription in force. Check yours in Usage & costs.' : (['fits', 'pass'].includes(scope) && localWhy) || `The catalogue has nothing under ${SCOPES.find(([id]) => id === scope)[1]}.`}
        </Notice>}
      {rows.length > most && <button type="button" data-place="more" className={`${BTN} mt-3 self-start`} onClick={() => setMost(most + ROWS)}>Show {Math.min(ROWS, rows.length - most)} more of {rows.length}</button>}
      <Credit body={body}>Desk never runs Fable. Closed means the weights aren’t released.</Credit>
      {panel && <FilterPanel items={items} filters={filters} now={now} onClose={() => setPanel(false)} onApply={(f) => { setFilters(f); setComparing(false); setPanel(false); }} />}
    </>
  );
}

// ---- Effort levels -------------------------------------------------------------------------------------
const WEIGHTS = { open: 'Open weights', closed: 'Closed weights', unknown: 'Weights not known' };
function EffortLevels({ body, local, kept }) {
  const { items, fx, ranking } = body;
  // A copy kept from another order's read says nothing of the best balance.
  const balanced = ranking.order === 'balance';
  const mine = items.filter((m) => m.runnable);
  const shown = mine.length ? mine : items.filter((m) => m.efforts.some((e) => e.measured));
  const extra = [...new Map(shown.flatMap((m) => m.efforts).filter((e) => !EFFORTS.includes(e.effort)).map((e) => [e.effort, e])).values()].sort(byEffort).map((e) => e.effort);
  const columns = [...EFFORTS, ...extra];
  const under = (m) => `${WEIGHTS[m.weights]}${m.weights === 'open' && local.has(m.id) ? `, 8 local agents: ${verdictOf(local.get(m.id)).word.toLowerCase()}` : ''}${limitsOf(m).map((l) => `, ${l.word.toLowerCase()}`).join('')}`;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-1 text-[13px] text-muted-fg">
        <div className="max-w-[680px]"><h2 className="m-0 mb-1 text-[17px] font-semibold tracking-tight text-foreground">How far to turn each model up</h2>
          {balanced ? `Yellow is each model’s best balance of coding index, cost and time. ${effortWhy(shown)}` : kept && 'This copy was ranked another way, so no best balance is marked.'}</div>
        <span className="text-xs">Each cell: coding index, cost per task, time per task</span>
      </div>
      {!mine.length && <p role="status" className="m-0 mb-3 text-[13px] text-muted-fg">No model is ready to run, so this shows every measured one.</p>}
      <Table label="Each model at every effort" min="min-w-[760px]">
        <thead><tr><Th width="25%">Model</Th>{columns.map((e) => <Th key={e}>{effortName(e)}</Th>)}</tr></thead>
        <tbody>{shown.map((m) => (
          <tr key={m.id} data-row={m.id}>
            <th scope="row" className="border-b border-border px-3 py-3.5 text-left align-top font-semibold">{m.release}<Sub>{[m.publisher, listed(planNames(m))].filter(Boolean).join(' · ')}<br />{under(m)}</Sub></th>
            {columns.map((effort) => {
              const e = m.efforts.find((x) => x.effort === effort);
              const best = balanced && e?.score != null && e === m.efforts[0] && m.efforts.filter((x) => x.measured).length > 1;
              return (
                <td key={effort} data-effort={effort ?? ''} data-best={best ? '' : undefined} className="border-b border-border p-1.5 align-top">
                  {e?.measured ? (
                    <div className={`rounded-md px-2.5 py-2 text-xs leading-[17px] ${best ? 'bg-primary text-primary-fg' : 'text-muted-fg'}`}>
                      <div className={`text-[22px] leading-[26px] font-semibold tracking-tight ${best ? '' : 'text-foreground'}`}>{indexText(e)}{best && <span className="sr-only">, best balance</span>}</div>
                      {costText(e, fx)}<br />{timeText(e)}
                    </div>
                  ) : <div className="px-2.5 py-2 text-xs text-muted-fg">Not measured</div>}
                </td>
              );
            })}
          </tr>
        ))}</tbody>
      </Table>
      <Credit body={body}>{balanced && `Coding counts for ${ranking.weights.coding_index}% of the balance, cost ${ranking.weights.cost}% and time ${ranking.weights.time}%.`}</Credit>
    </>
  );
}

// ---- 8 local agents ------------------------------------------------------------------------------------
const Quiet = ({ children }) => <span className="text-xs font-normal text-muted-fg">{children}</span>;
function LocalRow({ m, limits: { agents, memory_gb } }) {
  const l = m.local, big = l.verdict === 'too_big', share = (n) => ((n ?? 0) / memory_gb) * 100;
  const each = eachText(l), total = l.total_tokens_per_second, tested = l.tested_agents;
  const fewer = total != null && tested != null && tested < agents;
  const cell = 'border-b border-border px-3 py-[13px] align-top';
  return (
    <tr data-row={m.id}>
      <th scope="row" className={`${cell} text-left font-semibold`}>{m.release}<Sub>{m.weight_licence}</Sub></th>
      <td className={`${cell} text-right text-[15px] font-semibold`}>{m.coding_index == null ? <Quiet>No score</Quiet> : indexText(m)}</td>
      <td className={cell} data-memory="">{memoryText(l, memory_gb)}<Bar className="mt-1.5 mb-[5px] h-2" parts={big ? [['bg-needs', 100]] : [['bg-bar', share(l.weights_gb)], ['bg-muted-fg', share(l.context_gb)]]} />
        <Sub>{[l.build, total != null && l.host && `on ${l.host}`].filter(Boolean).join(' · ')}</Sub></td>
      <td className={`${cell} text-right`} data-total="">{total != null ? <><span className="text-[15px]">{total}</span><Sub>{tested == null ? 'Agents not given' : `${tested} at once`}</Sub></> : <Quiet>{big ? 'Won’t load' : 'No test found'}</Quiet>}</td>
      <td className={`${cell} text-right text-[15px]`} data-each="">{each ?? <Quiet>{fewer ? `${Math.floor(total / tested)} with ${tested}` : '–'}</Quiet>}</td>
      <td className={cell}><Tag {...verdictOf(l, agents)} /></td>
    </tr>
  );
}

function LocalAgents({ body, ranked }) {
  const { items, local: limits } = body;
  if (!items.length) return <Notice data-state="no-local" title="No open-weight models yet">Desk can’t say what a Mac Studio could run until the catalogue holds a model with open weights.</Notice>;
  const pick = ranked ? pickOf(inScope(ranked.items, 'mine', new Map()), 'mine') : null;
  const { head, why } = localSaid(items, pick && { m: pick, best: pick.efforts[0] }, limits);
  const contexts = [...new Set(items.filter((m) => m.local.total_tokens_per_second != null).map((m) => m.local.context_per_agent).filter((n) => n != null))].sort((a, b) => a - b);
  const scores = creditsOf([...items.map((m) => m.coding_source), pick?.efforts[0].source]);
  const runs = creditsOf(items.map((m) => m.local.source));
  return (
    <>
      <section data-said="" className="mb-[18px] rounded-lg bg-needs-bg px-5 py-[18px] text-[13px] text-needs">
        <div className="font-medium">Eight coding agents on one {limits.memory_gb} GB Mac Studio</div>
        <h2 className="mt-0.5 mb-1 text-[26px] leading-[30px] font-semibold tracking-tight text-foreground">{head}</h2>
        <div>{why}</div>
      </section>
      <Table label="Open-weight models on one Mac" min="min-w-[760px] min-[1200px]:min-w-[860px]">
        <thead><tr>
          <Th width="19%" sub="Licence">Open-weight model</Th><Th width="11%" right sub="Higher is better">Coding index</Th><Th width="28%" sub="One copy, shared by every agent">Memory</Th>
          <Th width="15%" right sub="Tokens/s, every agent">Total speed</Th><Th width="13%" right sub={`Tokens/s, ${limits.agents} at once`}>Per agent</Th><Th width="14%" sub={`At least ${limits.min_tokens_per_second} tokens/s each`}>{limits.agents} agents</Th>
        </tr></thead>
        <tbody>{items.map((m) => <LocalRow key={m.id} m={m} limits={limits} />)}</tbody>
      </Table>
      <p data-credit="" className="mt-3 mb-0 text-xs leading-[17px] text-muted-fg">
        {scores.length > 0 && <>Coding index from <Sites credits={scores} />, for the hosted model. A compressed copy may score lower. </>}
        {runs.length > 0 && <>Sizes and speeds from <Sites credits={runs} />. </>}
        Context is what {limits.agents} agents need together; where none is shown, it comes on top.
        {contexts.length > 0 && ` The tests gave each agent ${listed(contexts.map((n) => n.toLocaleString('en-GB')))} tokens of context. Coding agents usually hold more, so expect less.`}
        {' '}A test with more than {limits.agents} agents sets the most each of {limits.agents} could get. The pass mark is {limits.min_tokens_per_second} tokens/s for each agent.
      </p>
    </>
  );
}

// ---- the sources ---------------------------------------------------------------------------------------
// What is wrong now and what to do about it, then what a refresh or a recovery came to. It is there before it has
// anything to say, so each new line is announced, and only that line.
const TO = 'font-medium text-foreground underline underline-offset-2';
function Feed({ path, notices, said, go, retry }) {
  return (
    <div aria-live="polite" aria-atomic="false" aria-relevant="additions text" data-feed="" className="text-[13px]">
      {notices.length > 0 && (
        <ul className="m-0 mb-[15px] flex list-none flex-col gap-1.5 rounded-lg bg-needs-bg px-4 py-3.5 text-needs">
          {notices.map(({ id, text, action, retry: again }) => (
            <li key={id} data-notice={id}>{text}
              {action && action.to !== path && <> <a href={action.to} className={TO} onClick={(e) => { e.preventDefault(); go(action.to); }}>{action.label}</a></>}
              {again && <> <button type="button" className={TO} onClick={retry}>Try again</button></>}</li>
          ))}
        </ul>
      )}
      {said.length > 0 && <div className="mb-[15px] flex flex-col gap-1.5 rounded-lg bg-subtle px-4 py-3.5">{said.map(([id, text]) => <p key={id} data-said-of={id} className="m-0">{text}</p>)}</div>}
    </div>
  );
}

// `read` as it last came back, while another is on its way in its place: a view or an order just chosen neither drops
// what was wrong nor reads as its end.
function useSettled(read) {
  const was = useRef(null);
  if (read && !read.pending) was.current = read;
  return was.current;
}

// Says when a source that something was wrong with can be relied on again, and when the catalogue itself is read
// after a try that failed. `bad` holds the ids now wrong, `unanswered` whether any read of the screen's came to nothing
// and `live` whether every one has an answer to trust.
function useRecovered(items, bad, unanswered, live) {
  const [text, setText] = useState(null);
  const was = useRef({ bad: new Set(), unanswered: false });
  useEffect(() => {
    const back = (items ?? []).filter((s) => was.current.bad.has(s.id) && s.status === 'ok' && !bad.includes(s.id));
    const read = was.current.unanswered && live;
    if (back.length || read) setText([read && 'The catalogue is read live again.', back.length && recoveredText(back)].filter(Boolean).join(' '));
    else if (bad.some((id) => !was.current.bad.has(id)) || (unanswered && !was.current.unanswered)) setText(null);
    was.current = { bad: new Set(items ? bad : was.current.bad), unanswered: unanswered || (was.current.unanswered && !live) };
  }, [items, bad.join('\n'), unanswered, live]);
  return text;
}

const STATED = { ok: 'plain', missing: 'plain' };
function Registry({ items, owner, now }) {
  const cell = `${CELL} align-top`;
  return (
    <>
      <h2 className="m-0 mb-1 text-[17px] font-semibold tracking-tight">Source registry</h2>
      <p className="m-0 mb-3 text-[13px] text-muted-fg">All times are UTC. Refresh reads again what Desk has saved: it asks no provider, runs no model and changes no subscription.</p>
      <Table label="Where the figures come from" min="min-w-[760px]">
        <thead><tr><Th width="24%">Feed</Th><Th width="24%">Last good</Th><Th width="22%">Next check</Th><Th width="30%">Method</Th></tr></thead>
        <tbody>{items.map((s) => {
          const status = statusOf(s, now), command = commandOf(s, owner, now), first = beforeCommand(s), credit = [s.attribution && !sourceName(s).startsWith(s.attribution) && `Credit: ${s.attribution}`, s.licence].filter(Boolean).join(' · ');
          return (
            <tr key={s.id} data-source={s.id}>
              <th scope="row" className={`${cell} text-left font-semibold`}><Site name={sourceName(s)} site={s.site} />{credit && <Sub>{credit}</Sub>}</th>
              <td className={cell}>{s.good_at ? readText(s.good_at) : status === 'missing' && s.kind === 'scores' ? 'Not imported' : 'Never read'}{s.good_at && <Sub>{ageText(s.good_at, now)}</Sub>}
                {!STATED[status] && <div className="mt-1"><Tag word={STATUS_WORD[status]} tone="warn" /></div>}</td>
              <td className={cell}>{nextCheck(s, now)}</td>
              <td className={cell}>{methodOf(s)}
                {first && <Sub>{first}</Sub>}
                {command && <Sub>In Terminal: <code className="font-mono text-[11.5px] break-words text-foreground select-all">{command}</code></Sub>}</td>
            </tr>
          );
        })}</tbody>
      </Table>
    </>
  );
}

// ---- the screen ----------------------------------------------------------------------------------------
// Nothing is read until the snapshot says whose models they are, and another owner's start afresh. `sized` with no
// snapshot is a server that gave none (App.jsx): that is said, and `retry` asks it again.
export function Models({ sized = false, retry, ...props }) {
  if (props.snapshot) return <Screen key={props.snapshot.models?.scope ?? ''} {...props} />;
  return (
    <main aria-label="Models" className="px-4 pt-5 pb-6 min-[1200px]:px-6">{TITLE}
      {sized ? <Unanswered className="mt-3" error="Desk’s server didn’t say whose models to show, so none are shown." retry={retry} /> : <Loading />}</main>
  );
}
const TITLE = <h1 className="m-0 text-2xl leading-[34px] font-semibold tracking-tight">Models</h1>;

function Screen({ path, go, snapshot, get = (u, o) => fetch(u, o) }) {
  const view = viewOf(path);
  const now = useNow();
  const [order, setOrder] = useKept('models-order', 'balance');
  const owner = snapshot.models?.scope ?? null;
  const again = `${snapshot.models?.rev} ${snapshot.models?.sources}`;
  const failed = "desk can't read the model catalogue.";
  // Only the Ranked view goes by the order chosen: the others are about the balance.
  const rankedUrl = urlOf(`order=${view === 'ranked' ? order : 'balance'}`, owner), localUrl = urlOf('view=local', owner), sourcesUrl = sourcesOf(owner);
  const ranked = useRead(get, rankedUrl, again, failed, { read: readList, keep: true });
  const local = useRead(get, localUrl, again, failed, { read: readList });
  const sources = useRead(get, sourcesUrl, again, "desk can't read where its figures come from.");
  const localOf = useMemo(() => new Map((local?.body?.items ?? []).map((m) => [m.id, m.local])), [local?.body]);
  const [read, url] = { local: [local, localUrl], sources: [sources, sourcesUrl] }[view] ?? [ranked, rankedUrl];
  const at = ranked?.body?.ranking?.scores_read_at ?? null;
  const age = at ? daysOld(at, now) : 0;
  const none = read?.body ? nothing(read.body, !['local', 'sources'].includes(view)) : null;
  const link = (to) => (e) => { e.preventDefault(); if (to !== path) go(to); };

  const ofSources = (sources?.body?.items ?? []).map((s) => sourceNotice(s, now)).filter(Boolean);
  const ofModels = useMemo(() => limitNotices(ranked?.body?.items ?? []), [ranked?.body]);
  const reads = [useSettled(ranked), useSettled(local), useSettled(sources)];
  const kept = keptNotice(reads.find((r) => r?.unanswered));
  const recovered = useRecovered(sources?.body?.items, ofSources.map((n) => n.id), !!kept, reads.every((r) => r?.body && !r.unanswered && r.body.state !== 'unreadable'));
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState(null);
  const refresh = async () => {
    if (refreshing) return;
    const urls = [rankedUrl, localUrl, sourcesUrl];
    setRefreshing(true);
    setRefreshed(null);
    await Promise.all(urls.map(readAgain));
    setRefreshing(false);
    const when = readText(new Date().toISOString());
    setRefreshed(urls.some(readFailed) ? `Refresh failed on ${when}.` : `Refresh complete. Desk’s saved catalogue was read on ${when}.`);
  };
  return (
    <main aria-label="Models" className="flex min-h-full flex-col px-4 pt-5 pb-6 min-[1200px]:px-6">
      <header className="flex flex-wrap items-center gap-2.5">
        {TITLE}
        <a href={REGISTRY} data-scores-read="" title="Where these figures come from" aria-current={view === 'sources' ? 'page' : undefined} onClick={link(REGISTRY)}
          className="ml-auto text-[13px] font-medium text-focus tabular-nums no-underline underline-offset-2 hover:underline">{at ? `Scores read ${readText(at)}` : 'Sources'}</a>
        {/* A read that gave nothing is the panel's to say (Feed), so the stamp never says it a second time. */}
        {!kept && <span className="text-xs text-muted-fg"><ResourceStamp url={url} aged={false} className="w-auto! max-w-none!" /></span>}
        <button type="button" data-place="refresh" aria-disabled={refreshing || undefined} onClick={refresh} className={`${BTN} gap-1.5 aria-disabled:opacity-50`}><Icon name="rotate-cw" size={14} />{refreshing ? 'Refreshing…' : 'Refresh'}</button>
      </header>
      <nav aria-label="Models pages" className="mt-1.5 mb-[18px] flex gap-6 border-b border-border text-[13px]">
        <a href="/models" aria-current={view === 'sources' ? 'true' : 'page'} onClick={link('/models')} className="-mb-px border-b-2 border-primary py-2.5 font-medium text-focus no-underline">Catalogue</a>
      </nav>
      <Feed path={path} notices={[kept, ...ofSources, ...(view === 'sources' ? [] : ofModels)].filter(Boolean)} said={[['refresh', refreshed], ['recovered', recovered]].filter(([, text]) => text)} go={go} retry={refresh} />
      {view !== 'sources' && (
        <nav aria-label="Catalogue view" className={`${GROUP} mb-4 self-start`}>
          {VIEWS.map(([id, to, label]) => <a key={id} href={to} aria-current={view === id ? 'page' : undefined} onClick={link(to)} className={chosen(view === id)}>{label}</a>)}
        </nav>
      )}
      {!none && view !== 'sources' && age >= OLD_DAYS && (
        <div role="status" data-old="" className="mb-[15px] flex flex-wrap gap-x-3 gap-y-1 rounded-lg bg-needs-bg px-4 py-3.5 text-[13px] text-needs"><b className="font-semibold">These scores are {age} days old.</b><span>Rankings may have changed.</span></div>
      )}
      {!read && <Loading what={view === 'sources' ? 'sources' : undefined} />}
      {read?.error && <Unanswered error={read.error} retry={() => readAgain(url)} />}
      {none}
      {read?.body && !none && (view === 'sources' ? <Registry items={read.body.items} owner={owner} now={now} /> : view === 'local' ? <LocalAgents body={read.body} ranked={ranked?.body?.ranking?.order === 'balance' ? ranked.body : null} />
        : view === 'efforts' ? <EffortLevels body={read.body} local={localOf} kept={!!read.unanswered} />
          : <Ranked body={read.body} local={localOf} localWhy={!local ? 'Desk is still reading the local results.' : local.error ? 'Desk couldn’t read the local results.' : null} now={now} order={read.unanswered ? read.body.ranking.order : order} setOrder={setOrder} />)}
    </main>
  );
}
