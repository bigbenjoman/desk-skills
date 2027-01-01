// The Models screen (approved boards catalogue-v4 and compare): one catalogue in three views, Ranked (/models), Effort
// levels (/models/efforts) and 8 local agents (/models/local), the models ticked in it side by side (/models/compare,
// models-compare.jsx), where its figures come from, the source registry (/models/sources, board v3 `sources`), and two
// that read none of the catalogue: Routing & capacity (/models/routing, routing.jsx) and My performance
// (/models/performance, performance.jsx). The catalogue is read from GET /api/models and GET /api/sources, again
// whenever the change stream says another revision is in force or a source was read. The server ranks and judges; the
// window only chooses among its rows (models-catalogue.js), so a model with no rank never gets one here. A row's name
// opens its routes (models-route.jsx).
//
// What is wrong with a source, a plan's quota or a route is said over every view of the catalogue (Feed), with what to do next. Refresh
// reads again what Desk has saved and nothing else: no read here asks a provider, runs a model or changes a subscription.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRead } from './connection.jsx';
import { useKept } from './kept.js';
import { RefreshButton, ResourceStamp, Unanswered } from './loading.jsx';
import {
  activeFilters, arenaText, byEffort, costText, creditsOf, daysOld, dayText, eachText, effortName, EFFORTS, effortWhy, FIELDS, indexText, inScope, limitsOf, localBrief, localSaid, macText, measuredElsewhere, memoryText, nameAt,
  OLD_DAYS, optionsOf, pickOf, pickWhy, planNames, readText, rowsOf, runsOn, SCOPE_SAID, SCOPES, scoreText, timeText, verdictOf,
} from './models-catalogue.js';
import { Compare, useCompared } from './models-compare.jsx';
import { MAX_PICKED, pickOf as tickOf, pickedModel } from './models-compare.js';
import { BTN, CELL, chosen, CONTROL, GROUP, Notice, Placeholder, Site, Sites, Sub, Table, Tag, Th } from './models-parts.jsx';
import { RouteDrawer } from './models-route.jsx';
import { ageText, beforeCommand, commandOf, goodText, keptNotice, limitNotices, methodOf, nextCheck, recoveredText, sourceName, sourceNotice, statusOf, STATUS_WORD } from './models-sources.js';
import { PERFORMANCE, Performance, usePerformance } from './performance.jsx';
import { readAgain, readFailed, readPages, readTrusted } from './resources.js';
import { ROUTING } from './routing.js';
import { Routing, useRouting } from './routing.jsx';
import { Button, useDialog } from './system.jsx';
import { useNow } from './usage-figures.js';
import { capital, listed, plural } from './words.js';

const VIEWS = [['ranked', '/models', 'Ranked'], ['efforts', '/models/efforts', 'Effort levels'], ['local', '/models/local', '8 local agents']];
const COMPARE = '/models/compare', REGISTRY = '/models/sources';
const viewOf = (path) => ({ [COMPARE]: 'compare', [REGISTRY]: 'sources' }[path] ?? VIEWS.find(([, to]) => to === path)?.[0] ?? 'ranked');
// Each order with its name, and what the pick is called under it.
const ORDERS = [['balance', 'Balanced', 'Best balance'], ['plan', 'On my plans', 'Best on your plans'], ['quality', 'Quality first', 'Best for quality'], ['cost', 'Cost first', 'Best on a budget'], ['speed', 'Speed first', 'Best for speed']];
const weightsText = (w) => capital([['coding', w.coding_index], ['cost', w.cost], ['time', w.time]].filter(([, n]) => n > 0).map(([name, n]) => `${name} ${n}%`).join(', '));
// Every harness together: the index scores each model in one of its own, and each row says which. Each url names its owner,
// so nothing kept of one owner's is ever drawn as another's.
const urlOf = (query, owner) => `/api/models?${query}&harness=any&limit=200${owner ? `&owner=${encodeURIComponent(owner)}` : ''}`;
const sourcesOf = (owner) => `/api/sources${owner ? `?owner=${encodeURIComponent(owner)}` : ''}`;
// The catalogue in whichever order it is asked for: another order's copy stands in for one that cannot be read.
const readList = readTrusted(readPages, (url) => url.replace(/([?&]order=)[^&]*/, '$1'));
// The rows drawn at first, and added by Show more: a search over thousands never draws them all.
const ROWS = 40;

const FIGURE = `${CELL} text-right text-[15px]`;

function Bar({ parts, className = '' }) {
  return (
    <span aria-hidden="true" className={`flex overflow-hidden rounded-full bg-border ${className}`}>
      {parts.map(([tone, share]) => <span key={tone} className={tone} style={{ width: `${Math.max(0, Math.min(100, share))}%` }} />)}
    </span>
  );
}

// ---- what every view shares ----------------------------------------------------------------------------
const indexCredits = (items) => creditsOf(items.flatMap((m) => m.efforts.map((e) => e.source)));

// Memoised, as the pick is: both read every model, which a keystroke in the search changes nothing of.
const Credit = memo(function Credit({ body, children }) {
  const { ranking, items, fx } = body;
  const rate = fx?.[ranking.currency];
  const caveats = creditsOf(items.flatMap((m) => m.efforts.filter((e) => e.cost_caveat).map((e) => e.source)));
  return (
    <p data-credit="" className="mt-3 mb-0 text-xs leading-[17px] text-muted-fg">
      Coding index{ranking.version ? ` v${ranking.version.replace(/^v/i, '')}` : ''}, cost and time from <Sites credits={indexCredits(items)} />. Cost is the API price
      {rate ? ` at 1 ${ranking.currency} = £${rate.gbp}, the rate on ${dayText(rate.as_of, 'short')}` : ''}, not what your plan charges. {children}
      {caveats.length > 0 && ` * ${listed(caveats.map((c) => c.name))} marks this cost with a caveat.`}
    </p>
  );
});

const BARS = [92, 78, 86, 70, 88, 74, 82];
function Loading({ what = 'model scores' }) {
  return (
    <Placeholder text={`Loading ${what}…`} bars={BARS}>
      <div aria-hidden="true" className="mb-[18px] h-[109px] rounded-lg border border-border bg-subtle" />
    </Placeholder>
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
const Pick = memo(function Pick({ m, e, note, ranking: { order, weights }, scope, items, fx }) {
  return (
    <section aria-live="polite" data-pick={m.id} className="mb-[18px] flex flex-wrap items-center gap-x-8 gap-y-[18px] rounded-lg bg-primary px-5 py-[18px] text-[13px] text-primary-fg">
      <div className="flex-[1_1_320px]">
        <div className="font-medium">{ORDERS.find(([id]) => id === order)[2]}{SCOPE_SAID[scope]}</div>
        <h2 className="mt-0.5 mb-1 text-[26px] leading-[30px] font-semibold tracking-tight">{nameAt(m, e, ' at ')}</h2>
        <div>{pickWhy(e, items, weights)}</div>
        {note && <div data-measured-in="">{note}</div>}
      </div>
      <dl className="m-0 flex flex-wrap gap-x-6 gap-y-3.5">
        {[['Coding index', indexText(e)], ['Cost per task', costText(e, fx)], ['Time per task', timeText(e)]].map(([label, value]) => (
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
  return <div className="flex items-center gap-[9px]"><span className="w-9 font-semibold">{scoreText(e)}</span><Bar className="h-1.5 flex-1" parts={[['bg-bar', Math.max(2, e.score)]]} /></div>;
}
function Figures({ e, fx, strong = false }) {
  if (!e?.measured) return <><td className={`${CELL} text-right text-xs text-muted-fg`}>Not measured</td><td className={FIGURE}>–</td><td className={FIGURE}>–</td></>;
  return <><td className={`${FIGURE} ${strong ? 'font-semibold' : ''}`}>{indexText(e)}</td><td className={FIGURE}>{costText(e, fx)}</td><td className={FIGURE}>{timeText(e)}</td></>;
}

// Drawn again only when something of its own changes, so a keystroke draws the rows it brings in and no others.
// `shown` is the row of these whose route drawer was last opened (rowKey), and onShow(m, key, effort) opens one's.
// `picked` is the tick, and `pick` the effort row recommended: its own row is marked where it shows, else its model's.
const rowKey = (id, effort) => (effort === undefined ? id : `${id}:${effort ?? ''}`);
const SHOWN = 'bg-muted *:first:shadow-[inset_3px_0_0_var(--primary)]';
const NAME = 'cursor-pointer rounded-sm text-left hover:underline focus-visible:outline-offset-0';
const ModelRows = memo(function ModelRows({ m, best, efforts, local, fx, pick, picked, full, onPick, open, onOpen, shown, onShow }) {
  const { on, note } = runsOn(m, best);
  const brief = localBrief(m, local);
  const several = efforts.length > 1;
  const name = nameAt(m, best?.measured ? best : null), isShown = shown === rowKey(m.id);
  const under = several && open && pick !== best ? pick : null;
  const tint = isShown ? SHOWN : pick && !under ? 'bg-pick' : 'bg-background';
  return (
    <>
      <tr data-row={m.id} data-picked={picked ? '' : undefined} aria-current={isShown || undefined} className={tint}>
        <th scope="row" className={`${CELL} text-left font-normal`}>
          <div className="flex items-center gap-2.5">
            <input type="checkbox" checked={picked} onChange={() => onPick(m, best)} aria-label={`Compare ${m.release}`}
              title={!picked && full ? `Up to ${MAX_PICKED} models can be compared` : undefined} className="m-0 size-4 shrink-0 accent-focus" />
            <div className="min-w-0 flex-1"><button type="button" aria-haspopup="dialog" aria-label={`${name}, route details`} onClick={() => onShow(m, rowKey(m.id), best?.effort ?? null)} className={`${NAME} font-semibold`}>{name}</button><Sub>{m.publisher}{m.desk_default && m.desk_default === best?.effort ? ' · Desk default' : ''}</Sub></div>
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
        <tr key={e.effort} data-effort={e.effort ?? ''} aria-current={shown === rowKey(m.id, e.effort) || undefined} className={shown === rowKey(m.id, e.effort) ? SHOWN : e === under ? 'bg-pick' : 'bg-subtle'}>
          <th scope="row" className={`${CELL} pl-9 text-left font-normal`}><button type="button" aria-haspopup="dialog" aria-label={`${m.release} at ${effortName(e.effort)}, route details`} onClick={() => onShow(m, rowKey(m.id, e.effort), e.effort)} className={NAME}>{effortName(e.effort)}</button></th>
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

// `localWhy` is why the local results are not to hand, null once they are; `held` the ticks of models still here.
function Ranked({ body, local, localWhy, now, order, setOrder, held, setPicked, go, drawer }) {
  const { items, fx, ranking } = body;
  const [scope, setScope] = useKept('models-scope', 'mine');
  const [query, setQuery] = useKept('models-query', '');
  const [filters, setFilters] = useKept('models-filters', {});
  // The model a tick past the most there can be was refused for.
  const [refused, setRefused] = useState(null);
  // The model whose efforts are open: null for the pick's until one is chosen, '' for none.
  const [opened, setOpened] = useKept('models-open', null);
  const [panel, setPanel] = useState(false);
  // The row whose routes were last shown, { id, key, effort }: it stays marked once the drawer over it is closed.
  const [routed, setRouted] = useKept('models-routed', null);
  const [showing, setShowing] = useState(false);
  const show = useCallback((m, key, effort) => { setRouted({ id: m.id, key, effort }); setShowing(true); }, []);
  const routedModel = showing ? items.find((m) => m.id === routed?.id) : null;
  const [most, setMost] = useState(ROWS);
  useEffect(() => { setMost(ROWS); }, [scope, query, filters, order]);
  const ticked = useMemo(() => new Set(held.map(pickedModel)), [held]);
  const among = useMemo(() => inScope(items, scope, local), [items, scope, local]);
  const rows = useMemo(() => rowsOf(among, { query, filters, fx, now }), [among, query, filters, fx]);
  const pick = useMemo(() => pickOf(rows), [rows]);
  const open = opened ?? pick?.m.id;
  const active = activeFilters(filters).length;
  const toggle = useCallback((m, best) => {
    const on = held.some((x) => pickedModel(x) === m.id), full = !on && held.length >= MAX_PICKED;
    setRefused(full ? m.release : null);
    if (!full) setPicked(on ? held.filter((x) => pickedModel(x) !== m.id) : [...held, tickOf(m.id, best?.effort)]);
  }, [held]);
  const unfold = useCallback((id) => setOpened(open === id ? '' : id), [open]);
  const clear = () => { setQuery(''); setFilters({}); };
  return (
    <>
      {pick && <Pick m={pick.m} e={pick.e} note={measuredElsewhere(pick)} ranking={ranking} scope={scope} items={items} fx={fx} />}
      <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-2.5 text-[13px]">
        <input type="search" aria-label="Find a model" placeholder="Find a model" value={query} onChange={(e) => setQuery(e.target.value)} className={`${CONTROL} w-50 placeholder:text-muted-fg`} />
        <select aria-label="Which models" value={scope} onChange={(e) => setScope(e.target.value)} className={`${CONTROL} font-medium`}>{SCOPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <button type="button" data-place="filters" aria-haspopup="dialog" onClick={() => setPanel(true)} className={BTN}>Filters{active > 0 && ` (${active})`}</button>
        <span role="status" data-count="" className="text-muted-fg">{plural(rows.length, 'model')}</span>
        <button type="button" data-place="compare" disabled={!held.length} title={held.length ? undefined : 'Tick the models to compare'} onClick={() => go(COMPARE)} className={`${BTN} ml-auto`}>Compare ({held.length})</button>
      </div>
      <p role="status" data-refused="" className={refused ? 'mt-0 mb-2.5 text-[13px] text-needs' : 'sr-only'}>{refused && `You can compare up to ${MAX_PICKED} models. Untick one to add ${refused}.`}</p>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2.5 text-[13px]">
        <span id="models-rank-by" className="font-medium">Rank by</span>
        <div role="group" aria-labelledby="models-rank-by" className={GROUP}>
          {ORDERS.map(([id, label]) => <button key={id} type="button" aria-pressed={order === id} onClick={() => setOrder(id)} className={chosen(order === id)}>{label}</button>)}
        </div>
        <span data-weights="" className="text-muted-fg">{weightsText(ranking.weights)}</span>
      </div>
      {rows.length > 0 ? (
        <Table label="Models, best first" min="min-w-[780px] min-[1200px]:min-w-[900px]">
          <thead><tr>
            <Th width="31%" sub="Each model at its best effort">Model and effort</Th><Th width="11%" sub="Out of 100">{ORDERS.find(([id]) => id === ranking.order)[1]}</Th>
            <Th width="11%" right sub="Higher is better">Coding index</Th><Th width="11%" right sub="Lower is better">Cost per task</Th><Th width="11%" right sub="Lower is better">Time per task</Th>
            <Th width="12%" sub="Your plan">Runs on</Th><Th width="13%" sub="256 GB Mac">8 local agents</Th>
          </tr></thead>
          <tbody>{rows.slice(0, most).map(({ m, best, efforts }) => (
            <ModelRows key={m.id} m={m} best={best} efforts={efforts} fx={fx} local={local.get(m.id)} pick={m === pick?.m ? pick.e : null} picked={ticked.has(m.id)} full={held.length >= MAX_PICKED}
              onPick={toggle} open={open === m.id} onOpen={unfold} shown={routed?.id === m.id ? routed.key : null} onShow={show} />
          ))}</tbody>
        </Table>
      ) : among.length > 0
        ? <Notice data-state="no-match" title="No models match" action={<button type="button" className={BTN} onClick={clear}>Clear search and filters</button>}>Nothing in {SCOPES.find(([id]) => id === scope)[1]} meets the search and filters together.</Notice>
        : <Notice data-state="empty" title={scope === 'mine' ? 'No model is ready to run' : 'No models here'} action={scope !== 'all' && <button type="button" className={BTN} onClick={() => setScope('all')}>Show all measured models</button>}>
          {scope === 'mine' ? 'None of these models is covered by a subscription in force. Check yours in Usage & costs.' : (['fits', 'pass'].includes(scope) && localWhy) || `The catalogue has nothing under ${SCOPES.find(([id]) => id === scope)[1]}.`}
        </Notice>}
      {rows.length > most && <button type="button" data-place="more" className={`${BTN} mt-3 self-start`} onClick={() => setMost(most + ROWS)}>Show {Math.min(ROWS, rows.length - most)} more of {rows.length}</button>}
      <Credit body={body}>Desk never runs Fable. Closed means the weights aren’t released.</Credit>
      {panel && <FilterPanel items={items} filters={filters} now={now} onClose={() => setPanel(false)} onApply={(f) => { setFilters(f); setPanel(false); }} />}
      {routedModel && <RouteDrawer {...drawer} m={routedModel} effort={routed.effort} order={ranking.order} fx={fx} go={go} onClose={() => setShowing(false)} />}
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
  const each = eachText(l), arena = arenaText(m.arena), total = l.total_tokens_per_second, tested = l.tested_agents, mac = macText(l, memory_gb);
  const fewer = total != null && tested != null && tested < agents;
  const cell = 'border-b border-border px-3 py-[13px] align-top';
  return (
    <tr data-row={m.id}>
      <th scope="row" className={`${cell} text-left font-semibold`}>{m.release}<Sub>{m.weight_licence}</Sub></th>
      <td className={`${cell} text-right text-[15px] font-semibold`}>{m.coding_index == null ? <Quiet>No score</Quiet> : indexText(m)}</td>
      <td className={`${cell} text-right`} data-arena="">{arena ? <><div className="text-[15px] font-semibold">{arena.score}</div><Sub>{arena.range}</Sub></> : <Quiet>No score</Quiet>}</td>
      <td className={cell} data-memory="">{memoryText(l, memory_gb)}<Bar className="mt-1.5 mb-[5px] h-2" parts={big ? [['bg-needs', 100]] : [['bg-bar', share(l.weights_gb)], ['bg-muted-fg', share(l.context_gb)]]} />
        {l.build && <Sub>{l.build}</Sub>}</td>
      <td className={`${cell} text-right`} data-each="">{total == null ? <Quiet>{big ? 'Won’t load' : 'No test found'}</Quiet> : <>
        <div className="text-[15px]">{each ?? <Quiet>{fewer ? `${Math.floor(total / tested)} with ${tested}` : '–'}</Quiet>}</div>
        <Sub>{Math.round(total)} in total{tested == null ? ', agents not given' : tested !== agents && `, ${tested} at once`}{mac && <><br />On {mac}</>}</Sub></>}</td>
      <td className={cell}><Tag {...verdictOf(l, agents)} /></td>
    </tr>
  );
}

function LocalAgents({ body, ranked }) {
  const { items, local: limits, arena } = body;
  if (!items.length) return <Notice data-state="no-local" title="No open-weight models yet">Desk can’t say what a Mac Studio could run until the catalogue holds a model with open weights.</Notice>;
  const pick = ranked ? pickOf(rowsOf(ranked.items)) : null;
  const { head, why } = localSaid(items, pick && { m: pick.m, best: pick.e }, limits);
  const tested = items.filter((m) => m.local.total_tokens_per_second != null);
  const contexts = [...new Set(tested.map((m) => m.local.context_per_agent).filter((n) => n != null))].sort((a, b) => a - b);
  const scores = creditsOf([...items.map((m) => m.coding_source), pick?.e.source]);
  const sizes = creditsOf(items.map((m) => m.local.size_source)), speeds = creditsOf(tested.map((m) => m.local.source));
  return (
    <>
      <section data-said="" className="mb-[18px] rounded-lg bg-needs-bg px-5 py-[18px] text-[13px] text-needs">
        <div className="font-medium">Eight coding agents on one {limits.memory_gb} GB Mac Studio</div>
        <h2 className="mt-0.5 mb-1 text-[26px] leading-[30px] font-semibold tracking-tight text-foreground">{head}</h2>
        <div>{why}</div>
      </section>
      <Table label="Open-weight models on one Mac" min="min-w-[760px] min-[1200px]:min-w-[860px]">
        <thead><tr>
          <Th width="20%" sub="Licence">Open-weight model</Th><Th width="11%" right sub="Higher is better">Coding index</Th><Th width="12%" right sub="Score and range">Arena coding</Th>
          <Th width="30%" sub="One copy, shared by every agent">Memory</Th><Th width="13%" right sub={`Tokens/s, ${limits.agents} at once`}>Per agent</Th><Th width="14%" sub={`At least ${limits.min_tokens_per_second} tokens/s each`}>{limits.agents} agents</Th>
        </tr></thead>
        <tbody>{items.map((m) => <LocalRow key={m.id} m={m} limits={limits} />)}</tbody>
      </Table>
      <p data-credit="" className="mt-3 mb-0 text-xs leading-[17px] text-muted-fg">
        {arena && 'Only the coding index and speed decide what passes. Arena is for information. Compare scores down a column, never across: each has its own scale. '}
        {scores.length > 0 && <>Coding index from <Sites credits={scores} />, for the hosted models. </>}
        {arena && <>Arena coding from <Sites credits={creditsOf([arena])} />’s board of {dayText(arena.board_at)}, for the hosted models. </>}
        {(scores.length > 0 || arena) && 'A compressed copy may score lower. '}
        {sizes.length > 0 && <>Sizes from <Sites credits={sizes} />{speeds.length > 0 ? ', ' : '. '}</>}
        {speeds.length > 0 && <>{sizes.length > 0 ? 'speeds' : 'Speeds'} from <Sites credits={speeds} />. </>}
        {contexts.length > 0 && `The speed tests gave each agent ${listed(contexts.map((n) => n.toLocaleString('en-GB')))} tokens of context. Coding agents usually hold more, so expect less. `}
        Where no context is shown, it comes on top.
        {tested.some((m) => m.local.at_most) && ` A test with more than ${limits.agents} agents sets the most each of ${limits.agents} could get.`}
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
              <td className={cell}>{s.good_at ? goodText(s) : status === 'missing' && s.kind === 'scores' ? 'Not imported' : 'Never read'}{s.good_at && <Sub>{ageText(s, now)}</Sub>}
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
      {sized ? <Unanswered className="mt-3" error="Desk’s server didn’t say whose models to show, so none are shown." retry={retry} /> : <Loading what={{ [PERFORMANCE]: 'your results', [ROUTING]: 'the last pass' }[props.path]} />}</main>
  );
}
const TITLE = <h1 className="m-0 text-2xl leading-[34px] font-semibold tracking-tight">Models</h1>;

// What a refresh says it read of a page that reads none of the catalogue; undefined for any other path.
const apartFrom = (path) => ({ [PERFORMANCE]: 'Your results were', [ROUTING]: 'The shadow router’s record was' })[path];

function Screen({ path, go, snapshot, get = (u, o) => fetch(u, o) }) {
  // `own` is whether this is one of those pages.
  const own = !!apartFrom(path), view = own ? null : viewOf(path), routing = path === ROUTING;
  const now = useNow();
  const [order, setOrder] = useKept('models-order', 'balance');
  const owner = snapshot.models?.scope ?? null;
  const again = `${snapshot.models?.rev} ${snapshot.models?.sources}`;
  const failed = "desk can't read the model catalogue.";
  const [picked, setPicked] = useKept('models-picked', []);
  // The Ranked view, and Compare after it, go by the order chosen: the others are about the balance.
  const rankedUrl = own ? null : urlOf(`order=${['ranked', 'compare'].includes(view) ? order : 'balance'}`, owner), localUrl = own ? null : urlOf('view=local', owner), sourcesUrl = own ? null : sourcesOf(owner);
  const results = usePerformance(get, path === PERFORMANCE, again, snapshot.models?.scope);
  const routed = useRouting(get, routing, again, snapshot.models?.scope, snapshot);
  const ranked = useRead(get, rankedUrl, again, failed, { read: readList, keep: true });
  const local = useRead(get, localUrl, again, failed, { read: readList });
  const sources = useRead(get, sourcesUrl, again, "desk can't read where its figures come from.");
  const localOf = useMemo(() => new Map((local?.body?.items ?? []).map((m) => [m.id, m.local])), [local?.body]);
  const [read, url] = routing ? [routed.shadow, routed.urls[1]] : own ? [results.read, results.url] : { local: [local, localUrl], sources: [sources, sourcesUrl] }[view] ?? [ranked, rankedUrl];
  const items = ranked?.body?.items;
  const held = useMemo(() => { const ids = new Set(items?.map((m) => m.id)); return picked.filter((p) => ids.has(pickedModel(p))); }, [items, picked]);
  const compared = useCompared({ on: view === 'compare', picks: held, items, order, owner, again, get });
  const at = ranked?.body?.ranking?.scores_read_at ?? null;
  const age = at ? daysOld(at, now) : 0;
  const none = !own && read?.body ? nothing(read.body, !['local', 'sources'].includes(view)) : null;
  const ended = own && !routing ? read?.body?.asOf : null;
  const link = (to) => (e) => { e.preventDefault(); if (to !== path) go(to); };
  // `current` is aria-current's word for the tab this page is under, or undefined.
  const tab = (to, current, label) => (
    <a href={to} aria-current={current} onClick={link(to)} className={`-mb-px border-b-2 py-2.5 font-medium no-underline ${current ? 'border-primary text-focus' : 'border-transparent text-muted-fg hover:text-foreground'}`}>{label}</a>
  );

  const ofSources = (sources?.body?.items ?? []).map((s) => sourceNotice(s, now)).filter(Boolean);
  const ofModels = useMemo(() => limitNotices(ranked?.body?.items ?? []), [ranked?.body]);
  const [side, tasks] = [useSettled(compared.read), useSettled(compared.own)];
  const reads = [useSettled(ranked), useSettled(local), useSettled(sources), ...(compared.url ? [side] : []), ...(compared.ownUrl ? [tasks] : [])];
  const kept = keptNotice(reads.find((r) => r?.unanswered));
  const recovered = useRecovered(sources?.body?.items, ofSources.map((n) => n.id), !!kept, reads.every((r) => r?.body && !r.unanswered && r.body.state !== 'unreadable'));
  const [refreshing, setRefreshing] = useState(false);
  // What the last refresh came to, said on the page it was of (the catalogue's are one): { page, text }.
  const page = own ? path : null;
  const [refreshed, setRefreshed] = useState(null);
  const said = [['refresh', refreshed?.page === page && refreshed.text], ['recovered', !own && recovered]];
  const refresh = async () => {
    if (refreshing) return;
    const urls = [rankedUrl, localUrl, sourcesUrl, compared.url, compared.ownUrl, results.url, ...routed.urls].filter(Boolean);
    setRefreshing(true);
    setRefreshed(null);
    await Promise.all(urls.map(readAgain));
    setRefreshing(false);
    const when = readText(new Date().toISOString());
    setRefreshed({ page, text: urls.some(readFailed) ? `Refresh failed on ${when}.` : `Refresh complete. ${apartFrom(page) ??'Desk’s saved catalogue was'} read on ${when}.` });
  };
  return (
    <main aria-label="Models" className="flex min-h-full flex-col px-4 pt-5 pb-6 min-[1200px]:px-6">
      <header className="flex flex-wrap items-center gap-2.5">
        {TITLE}
        {!own && <a href={REGISTRY} data-scores-read="" title="Where these figures come from" aria-current={view === 'sources' ? 'page' : undefined} onClick={link(REGISTRY)}
          className="ml-auto text-[13px] font-medium text-focus tabular-nums no-underline underline-offset-2 hover:underline">{at ? `Scores read ${dayText(at)}` : 'Sources'}</a>}
        {/* A catalogue read that gave nothing is the panel's to say (Feed), so the stamp never says it a second time. */}
        {(own || !kept) && <span className={`text-xs text-muted-fg tabular-nums ${own ? 'ml-auto' : ''}`}><ResourceStamp url={url} aged={false} className="w-auto! max-w-none!">{ended && <span data-last-ended="">Last attempt ended {readText(ended)}</span>}</ResourceStamp></span>}
        <RefreshButton busy={refreshing} onClick={refresh} className={BTN}>Refresh</RefreshButton>
      </header>
      <nav aria-label="Models pages" className="mt-1.5 mb-[18px] flex gap-6 border-b border-border text-[13px]">
        {tab('/models', own || view === 'compare' ? undefined : view === 'sources' ? 'true' : 'page', 'Catalogue')}{tab(COMPARE, view === 'compare' ? 'page' : undefined, 'Compare')}{tab(ROUTING, routing ? 'page' : undefined, 'Routing & capacity')}{tab(PERFORMANCE, path === PERFORMANCE ? 'page' : undefined, 'My performance')}
      </nav>
      <Feed path={path} notices={own ? [] : [kept, ...ofSources, ...(view === 'sources' ? [] : ofModels)].filter(Boolean)} said={said.filter(([, text]) => text)} go={go} retry={refresh} />
      {!own && !['compare', 'sources'].includes(view) && (
        <nav aria-label="Catalogue view" className={`${GROUP} mb-4 self-start`}>
          {VIEWS.map(([id, to, label]) => <a key={id} href={to} aria-current={view === id ? 'page' : undefined} onClick={link(to)} className={chosen(view === id)}>{label}</a>)}
        </nav>
      )}
      {!none && view !== 'sources' && age >= OLD_DAYS && (
        <div role="status" data-old="" className="mb-[15px] flex flex-wrap gap-x-3 gap-y-1 rounded-lg bg-needs-bg px-4 py-3.5 text-[13px] text-needs"><b className="font-semibold">These scores are {age} days old.</b><span>Rankings may have changed.</span></div>
      )}
      {!own && !read && <Loading what={view === 'sources' ? 'sources' : undefined} />}
      {read?.error && <Unanswered error={read.error} retry={() => readAgain(url)} />}
      {none}
      {routing && <Routing snapshot={snapshot} page={routed} now={now} go={go} />}
      {own && !routing && <Performance page={results} go={go} />}
      {!own && read?.body && !none && (view === 'sources' ? <Registry items={read.body.items} owner={owner} now={now} /> : view === 'local' ? <LocalAgents body={read.body} ranked={ranked?.body?.ranking?.order === 'balance' ? ranked.body : null} />
        : view === 'efforts' ? <EffortLevels body={read.body} local={localOf} kept={!!read.unanswered} />
          : view === 'compare' ? <Compare picks={held} {...compared} go={go} />
            : <Ranked body={read.body} held={held} setPicked={setPicked} go={go} local={localOf} localWhy={!local ? 'Desk is still reading the local results.' : local.error ? 'Desk couldn’t read the local results.' : null} now={now} order={read.unanswered ? read.body.ranking.order : order} setOrder={setOrder} drawer={{ owner, again, get }} />)}
    </main>
  );
}
