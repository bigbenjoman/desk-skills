// Every model, price, plan and result here is made up. The shapes are GET /api/compare's (desk-ui-models.mjs), which
// tests/test_desk_ui_models.mjs checks on the server's side.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chartOf, deskOf, paretoOf, PLOT } from './models-compare.js';
import { Models } from './models.jsx';
import { client } from './resources.js';
import { json } from './test-server.js';

const AT = new Date().toISOString();
const SOURCE = { site: 'bench.example', licence: 'Example terms', attribution: 'Example Bench' };
const FX = { USD: { gbp: 0.5, as_of: '2026-12-23' } };
const figures = (index, usd, minutes, more = {}) => ({ effort: 'high', measured: true, harness: 'claude', version: '2.1', basis: 'independent', coding_index: index, cost_micro: usd == null ? null : usd * 1e6,
  currency: usd == null ? null : 'USD', cost_caveat: false, time_s: minutes == null ? null : minutes * 60, as_of: AT, read_at: AT, source: SOURCE, ...more });
const priced = (at_0, at_100) => ({ gbp: { at_0, at_100 }, why: null, path: 'x', source: { site: 'prices.example', attribution: 'Example Prices' }, as_of: AT });
// Ace is best at everything but cost, Bolt the cheapest, Crux beaten by Bolt, Dune the fastest.
const ALL = {
  Ace: { figures: figures(60, 4, 10), example: priced(2, 1) }, Bolt: { figures: figures(50, 1, 12), example: priced(1.4, 0.6) },
  Crux: { figures: figures(45, 2, 20), example: priced(3, 2.5) }, Dune: { figures: figures(40, 3, 5), example: priced(0.5, 0.1) },
  Free: { figures: figures(30, 0, 30), example: priced(0, 0) }, Aged: { figures: figures(70, 1, 1, { version: '1.0' }), example: priced(1, 1) }, Bare: { figures: { ...figures(null, null, null), measured: false, harness: null, version: null, source: null }, example: { gbp: null, why: 'no_price', path: null, source: null, as_of: null } },
};
const catalogue = () => ({ v: 1, rev: 1, asOf: AT, stale: false, state: 'current', next: null, total: 6, fx: FX,
  ranking: { order: 'balance', weights: { coding_index: 50, cost: 25, time: 25 }, version: '2.1', currency: 'USD', scores_read_at: AT, sources: ['bench.example'] },
  items: Object.entries(ALL).map(([id, x], i) => ({ id, publisher: 'Glint', release: id, weights: 'closed', weight_licence: null, runnable: true, prohibited: false, desk_default: null, best_effort: 'high', rank: i + 1,
    efforts: [{ ...x.figures, score: 90 - i, exact: 90 - i }], routes: [{ id: `r-${id}`, provider: 'anthropic', path: id, effort: 'high', harness: 'claude', region: 'eu', tools: [], covered: true, runnable: true, plans: [{ kind: 'claude', plan: null }], held: [] }] })) });
const compareBody = (ids) => {
  const items = ids.map((id) => ({ id, effort: 'high', model: { id: id.split(':')[0], release: id.split(':')[0] }, routes: [], ...ALL[id.split(':')[0]] }));
  const versions = new Set(items.filter((i) => i.figures.measured).map((i) => i.figures.version));
  return { v: 1, rev: 1, state: 'current', items, differs: versions.size > 1 ? ['version'] : [], unmeasured: [], example: { input: 1000000, output: 100000 }, fx: FX };
};
const row = (id, more) => ({ id, attempts: 0, retries: 0, accepted: 0, unverified: 0, ms: null, per_task_usd: null, status: 'insufficient_evidence', why: ['no_attempts'], ...more });
const HOUR = 3_600_000;
const DONE = { attempts: 25, retries: 5, accepted: 20, unverified: 1, ms: 10 * HOUR, per_task_usd: { low: 1e6, high: 4e6 }, status: 'estimated', why: [] };

const snap = (rev = 1, scope = 'acme') => ({ models: { v: 1, rev, scope, sources: 'a' } });
const NO_SOURCES = { v: 1, rev: 1, state: 'current', items: [], next: null, total: 0 };
async function show(names, results = () => ({ items: [], desk: { state: 'current', month: '2026-11', min_attempts: 20 } })) {
  const asked = [], server = { state: 'current' };
  const get = vi.fn(async (url) => {
    if (url.startsWith('/api/sources')) return json(NO_SOURCES);
    if (server.state !== 'current') return json({ v: 1, rev: null, stale: true, state: server.state, items: [], next: null, total: 0 });
    if (!url.startsWith('/api/compare')) return json(url.includes('view=local') ? { ...catalogue(), items: [], local: { agents: 8, memory_gb: 256, min_tokens_per_second: 20 } } : catalogue());
    const q = new URL(url, 'http://desk').searchParams, ids = q.get('ids').split(',');
    asked.push({ ids, order: q.get('order'), harness: q.get('harness'), basis: q.get('basis'), owner: q.get('owner') });
    return json(q.get('basis') ? { state: 'current', ...results(ids) } : compareBody(ids));
  });
  const go = vi.fn(), at = (path, rev, scope) => <Models path={path} go={go} get={get} snapshot={snap(rev, scope)} />;
  const view = render(at('/models'));
  for (const n of names) fireEvent.click(await screen.findByLabelText(`Compare ${n}`));
  view.rerender(at('/models/compare'));
  if (names.length) await screen.findByRole('region', { name: 'Benchmark comparison' });
  return { asked, go, get, server, again: (path, rev, scope) => view.rerender(at(path, rev, scope)) };
}
const metric = (name) => [...document.querySelectorAll('tr[data-metric]')].find((r) => r.dataset.metric === name);
const cells = (name) => [...metric(name).querySelectorAll('td')].map((c) => c.textContent);
const names = () => [...document.querySelectorAll('tr[data-metric]')].map((r) => r.dataset.metric);
const spots = () => Object.fromEntries([...document.querySelectorAll('[data-point]')].map((g) => [g.dataset.point.split(':')[0], Number(g.querySelector('circle').getAttribute('cx'))]));
const top = () => Number(document.querySelector('[data-axis="cost"]').textContent.slice(1));
// What a circle's place on the cost axis says it costs.
const charted = () => Object.fromEntries(Object.entries(spots()).map(([k, cx]) => [k, Number((((cx - PLOT.left) / (PLOT.right - PLOT.left)) * top()).toFixed(2))]));
const four = ['Ace', 'Bolt', 'Crux', 'Dune'];
const pounds = (name) => cells(name).map((c) => Number(c.slice(1)));

beforeEach(() => { window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })); });
afterEach(() => { cleanup(); client.clear(); sessionStorage.clear(); });

describe('AC1 four models on one cost basis', () => {
  it('each has a column at the effort ticked, with its attempts an hour, attempts for £100 and trade-off', async () => {
    const { asked } = await show(four);
    expect(asked[0]).toEqual({ ids: four.map((n) => `${n}:high`), order: 'balance', harness: 'any', basis: null, owner: 'acme' });
    expect([...document.querySelectorAll('thead th')].map((h) => h.textContent)).toEqual(['Metric', ...four.map((n) => `${n}High · Claude Code`)]);
    expect(names()).toEqual(['Coding index', 'Minutes / attempt', 'Attempts / h · serial', 'API / attempt', 'Plan / attempt · est.', 'API attempts / £100', 'API for 2 at once', 'Pareto · cost, score, time']);
    expect(cells('Attempts / h · serial')).toEqual(['6.00', '5.00', '3.00', '12.00']);
    expect(cells('API / attempt')).toEqual(['£2.00', '£0.50', '£1.00', '£1.50']);
    expect(cells('API attempts / £100')).toEqual(['50', '200', '100', '66']);
    expect(cells('Pareto · cost, score, time')).toEqual(['Frontier', 'Frontier', 'Dominatedby Bolt', 'Frontier']);
    expect(charted()).toEqual({ Ace: 2, Bolt: 0.5, Crux: 1, Dune: 1.5 });
  });

  it('a new cache share moves the table, the trade-off and the chart to the same pounds', async () => {
    await show(four);
    const cache = screen.getByLabelText('Cache hit');
    for (const [share, each] of [[0, [2, 1.4, 3, 0.5]], [50, [1.5, 1, 2.75, 0.3]], [100, [1, 0.6, 2.5, 0.1]]]) {
      fireEvent.change(cache, { target: { value: String(share === 50 ? 51 : share) } });
      fireEvent.change(cache, { target: { value: String(share) } });
      expect(pounds(`API / example task · ${share}% cache`)).toEqual(each);
      expect(cells('Example tasks / £100')).toEqual(each.map((n) => Math.floor(100 / n + 1e-9).toLocaleString('en-GB')));
      expect(pounds('API for 2 at once')).toEqual(each.map((n) => Number((2 * n).toFixed(2))));
      expect(charted()).toEqual(Object.fromEntries(four.map((n, i) => [n, each[i]])));
    }
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('Bolt: £0.60, coding index 50, 12.0 minutes');
    expect(document.querySelector('[data-basis]').textContent).toContain('an example task at standard list prices from Example Prices, 100% of its input read from the cache, at 1 USD = £0.5.');
    fireEvent.click(screen.getByRole('button', { name: 'Published cost' }));
    expect(cells('API / attempt')).toEqual(['£2.00', '£0.50', '£1.00', '£1.50']);
    expect(charted().Bolt).toBe(0.5);
  });

  it('the number at once scales a cost and never the time, whose speed under load is unknown', async () => {
    await show(['Ace', 'Bolt']);
    fireEvent.change(screen.getByLabelText('Workers'), { target: { value: '4' } });
    expect(cells('API for 4 at once')).toEqual(['£8.00', '£2.00']);
    expect(cells('Attempts / h · serial')).toEqual(['6.00', '5.00']);
    expect(document.querySelector('[data-scenario]').textContent).toBe('50% hits · £1.00 to £1.50 each · £4.00 to £6.00 for 4 simultaneous · speed unknown');
  });

  it('one with no result or no price is said to have none, and takes no part in the trade-off', async () => {
    await show(['Ace', 'Bolt', 'Bare']);
    expect(['Coding index', 'Minutes / attempt', 'API / attempt', 'API attempts / £100', 'Pareto · cost, score, time'].map((m) => cells(m)[2])).toEqual(['Not measured', '–', 'No API price', 'No API price', 'Unknown']);
    expect(document.querySelector('figcaption').textContent).toBe('Not on the chart, for want of a score, cost or time: Bare.');
    fireEvent.click(screen.getByRole('button', { name: 'Example task' }));
    expect(cells('API / example task · 50% cache')[2]).toBe('No list price');
  });

  it('one that costs nothing says so, and is on the chart at £0, alone or beside another', async () => {
    await show(['Ace', 'Free']);
    expect(['API / attempt', 'API attempts / £100'].map((m) => cells(m)[1])).toEqual(['£0.00', 'No charge']);
    expect([charted(), document.querySelector('figcaption')]).toEqual([{ Ace: 2, Free: 0 }, null]);
    expect(chartOf([{ id: 'f', name: 'Free', index: 30, minutes: 30, gbp: 0 }])).toMatchObject({ x: [0, 1], points: [{ cx: PLOT.left }] });
  });
});

describe('AC2 what cannot be compared', () => {
  it('two benchmark versions say so, with no trade-off and no chart, until one version is chosen', async () => {
    const { asked } = await show(['Ace', 'Bolt', 'Aged']);
    expect(document.querySelector('[data-differs]').textContent).toContain('can’t be ranked against each other: their benchmark versions differ or aren’t given.');
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent).slice(1)).toEqual(['AceHigh · Claude Code · v2.1', 'BoltHigh · Claude Code · v2.1', 'AgedHigh · Claude Code · v1.0']);
    expect(cells('Pareto · cost, score, time')).toEqual(['Not ranked', 'Not ranked', 'Not ranked']);
    expect(document.querySelector('[data-chart]')).toBeNull();
    fireEvent.change(screen.getByLabelText('Benchmark version'), { target: { value: '2.1' } });
    await waitFor(() => expect(document.querySelector('[data-differs]')).toBeNull());
    expect(asked.at(-1).ids).toEqual(['Ace:high', 'Bolt:high']);
    expect(cells('Pareto · cost, score, time')).toEqual(['Frontier', 'Frontier']);
    expect(document.querySelector('[data-chart]')).not.toBeNull();
  });

  it('with none ticked it says how many can be, and asks the server for nothing', async () => {
    const { asked, go } = await show([]);
    expect(await screen.findByRole('heading', { name: 'No models picked yet' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose models' }));
    expect(go).toHaveBeenCalledWith('/models');
    expect(asked).toEqual([]);
  });

  it('points that tie are both on the frontier, and one alone is compared with nothing', () => {
    const p = (id, more) => ({ id, name: id, index: 50, minutes: 10, gbp: 1, ...more });
    const words = (ps) => [...paretoOf(ps).values()].map((x) => x.word);
    expect(words([p('a'), p('b')])).toEqual(['Frontier', 'Frontier']);
    expect(words([p('a'), p('b', { gbp: 2 })])).toEqual(['Frontier', 'Dominated']);
    expect(words([p('a'), p('b', { minutes: null })])).toEqual(['Not compared', 'Unknown']);
  });

  it('names on the chart cover neither each other nor a circle, even where four points nearly meet', () => {
    const near = ['Longest name of them', 'Another long name', 'A third long name', 'And a fourth one'].map((name, i) => ({ id: name, name, index: 50 + i / 10, minutes: 10, gbp: 2 + i / 50 }));
    const { points } = chartOf(near);
    const boxes = points.map((q) => ({ x: q.label.x, y: q.label.y - 11, w: q.name.length * 6.6, h: 14 })).concat(points.map((q) => ({ x: q.cx - q.r, y: q.cy - q.r, w: 2 * q.r, h: 2 * q.r })));
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const [i, a] of boxes.entries()) for (const [k, b] of boxes.entries()) if (i < 4 && k > i) expect(hit(a, b)).toBe(false);
    expect(boxes.every((x) => x.x >= PLOT.left && x.x + x.w <= PLOT.w && x.y >= 0)).toBe(true);
  });
});

describe('AC3 desk’s own results', () => {
  const desk = () => fireEvent.change(screen.getByLabelText('Comparison basis'), { target: { value: 'desk' } });

  it('verified tasks have an hourly rate, a cost and a number for £100, each a range where the cost is one', async () => {
    const { asked } = await show(['Ace', 'Bolt'], (ids) => ({ items: [row(ids[0], DONE), row(ids[1], { ...DONE, per_task_usd: { low: 2e6, high: 2e6 } })], desk: { state: 'current', month: '2026-11', min_attempts: 20 } }));
    expect(asked.every((a) => a.basis === null)).toBe(true);
    desk();
    await screen.findByRole('region', { name: 'Accepted Desk tasks' });
    expect(cells('Accepted / attempts')).toEqual(['20 / 251 more merged, not verified', '20 / 251 more merged, not verified']);
    expect(cells('Verified / hour')).toEqual(['2.00', '2.00']);
    expect(cells('£ / acceptance')).toEqual(['£0.50 to £2.00', '£1.00']);
    expect(cells('Per £100')).toEqual(['50 to 200', '100']);
    expect(document.querySelector('[data-basis]').textContent).toContain('Desk’s own runs on this computer in November 2026.');
  });

  it('with no verified task every completion figure is unavailable, and no attempt estimate takes its place', async () => {
    await show(['Ace', 'Bolt'], (ids) => ({ items: [row(ids[0], { ...DONE, accepted: 0, unverified: 0, per_task_usd: null, why: ['no_accepted_task'] }), row(ids[1])], desk: { state: 'current', month: '2026-11', min_attempts: 20 } }));
    const estimates = cells('API attempts / £100');
    desk();
    await screen.findByRole('region', { name: 'Accepted Desk tasks' });
    expect(names()).toEqual(['Accepted / attempts', 'Verified / hour', '£ / acceptance', 'Per £100']);
    expect(cells('Accepted / attempts')).toEqual(['0 / 25', 'UnavailableNo attempts']);
    for (const m of ['Verified / hour', '£ / acceptance', 'Per £100']) expect(cells(m)).toEqual(['UnavailableNo verified task', 'UnavailableNo attempts']);
    expect(document.querySelector('[data-chart], [data-cache]')).toBeNull();
    fireEvent.change(screen.getByLabelText('Comparison basis'), { target: { value: 'benchmark' } });
    expect(cells('API attempts / £100')).toEqual(estimates);
  });

  it('too few attempts give the counts and no rate, and a fee nobody entered is named', () => {
    const few = deskOf(row('x', { attempts: 3, accepted: 3, why: ['too_few_attempts'] }), 20, FX);
    expect([few.accepted.text, few.per_hour.why, few.each.why]).toEqual(['3 / 3', 'Under 20 attempts', 'Under 20 attempts']);
    // Runs desk could not match to it are no zero: each figure is unavailable, and says why.
    const unknown = { attempts: null, retries: null, accepted: null, unverified: null };
    for (const [code, said] of [['runs_mixed', 'Every ticket used another model or effort too'], ['effort_not_recorded', 'Its runs’ effort wasn’t recorded'], ['runs_unidentified', 'Some runs match no model here']]) {
      expect(Object.values(deskOf(row('x', { ...unknown, why: [code] }), 20, FX))).toEqual(Array(4).fill({ why: said }));
    }
    const unpaid = deskOf(row('x', { ...DONE, per_task_usd: null, why: ['fee_not_entered'] }), 20, FX);
    expect([unpaid.per_hour.text, unpaid.each.why, unpaid.per_100.why]).toEqual(['2.00', 'Plan fee not entered', 'Plan fee not entered']);
  });

  it('a cost of nothing is £0.00 with no number for £100, and only a missing rate is called one', () => {
    const said = (low, high, fx = FX) => { const d = deskOf(row('x', { ...DONE, per_task_usd: { low, high } }), 20, fx); return [d.each, d.per_100].map((c) => c.text ?? c.why); };
    expect(said(0, 0)).toEqual(['£0.00', 'No charge']);
    expect(said(0, 4e6)).toEqual(['£0.00 to £2.00', '50 or more']);
    expect(said(2e6, 2e6, {})).toEqual(['No exchange rate', 'No exchange rate']);
  });

  it('where desk’s records cannot be matched it says so, and a refused read offers another try', async () => {
    await show(['Ace'], (ids) => ({ items: [row(ids[0])], desk: { state: 'absent', month: '2026-11', min_attempts: 20 } }));
    desk();
    expect((await screen.findByText('Desk hasn’t matched its past runs to these models yet.')).getAttribute('role')).toBe('status');
    expect(cells('Per £100')).toEqual(['Unavailable']);
    cleanup();
    client.clear();
    const get = vi.fn(async (url) => (url.startsWith('/api/compare') ? json({ error: { code: 'read', message: 'The catalogue is locked.' } }, 500) : json(url.startsWith('/api/sources') ? NO_SOURCES : catalogue())));
    const view = render(<Models path="/models" go={() => {}} get={get} snapshot={snap()} />);
    fireEvent.click(await screen.findByLabelText('Compare Ace'));
    view.rerender(<Models path="/models/compare" go={() => {}} get={get} snapshot={snap()} />);
    expect((await screen.findByRole('alert')).textContent).toBe('The catalogue is locked. Try again');
  });
});

describe('with the catalogue gone wrong or read again (DS-1890)', () => {
  const kept = () => document.querySelector('[data-notice="kept"]')?.textContent ?? null;
  it('the comparison stays as the last good copy and is said to be one, until the catalogue can be trusted again', async () => {
    const { server, again } = await show(['Ace', 'Bolt']);
    expect(kept()).toBeNull();
    server.state = 'unreadable';
    again('/models/compare', null);
    await waitFor(() => expect(kept()).toMatch(/^Refresh failed, because the saved catalogue doesn’t match its own record\. Showing the last good copy/));
    expect(cells('API / attempt')).toEqual(['£2.00', '£0.50']);
    expect(screen.queryByRole('alert')).toBeNull();
    // One never read before has no copy to show, and says why.
    fireEvent.change(screen.getByLabelText('Comparison basis'), { target: { value: 'desk' } });
    expect((await screen.findByRole('alert')).textContent).toBe('Desk can’t read its model catalogue, so it can’t compare these models. Try again');
    server.state = 'current';
    fireEvent.change(screen.getByLabelText('Comparison basis'), { target: { value: 'benchmark' } });
    again('/models/compare', 2);
    await waitFor(() => expect(kept()).toBeNull());
    expect(document.querySelector('[data-feed]').textContent).toContain('The catalogue is read live again.');
  });

  it('Refresh reads the comparison shown and desk’s own results again', async () => {
    const { asked } = await show(['Ace', 'Bolt'], (ids) => ({ items: ids.map((id) => row(id, DONE)), desk: { state: 'current', month: '2026-11', min_attempts: 20 } }));
    fireEvent.change(screen.getByLabelText('Comparison basis'), { target: { value: 'desk' } });
    await screen.findByRole('region', { name: 'Accepted Desk tasks' });
    const before = asked.length;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(document.querySelector('[data-said-of="refresh"]').textContent).toMatch(/^Refresh complete/));
    expect(asked.slice(before).map((a) => a.basis).sort()).toEqual(['desk', null]);
  });

  it('another owner’s window asks for its own comparison, and models picked anew never show the ones before', async () => {
    const { asked, again } = await show(['Ace', 'Bolt']);
    again('/models');
    for (const n of ['Ace', 'Bolt', 'Crux']) fireEvent.click(screen.getByLabelText(`Compare ${n}`));
    again('/models/compare');
    expect(screen.getByText('Loading the comparison…')).toBeTruthy();
    await screen.findByRole('region', { name: 'Benchmark comparison' });
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent).slice(1)).toEqual(['CruxHigh · Claude Code']);
    again('/models', 1, 'employer');
    fireEvent.click(await screen.findByLabelText('Compare Dune'));
    again('/models/compare', 1, 'employer');
    await screen.findByRole('region', { name: 'Benchmark comparison' });
    expect(asked.at(-1)).toMatchObject({ ids: ['Dune:high'], owner: 'employer' });
  });
});

describe('the page by keyboard', () => {
  it('every control has a name, in the order the page reads, and Compare is the page shown', async () => {
    await show(four);
    const main = screen.getByRole('main');
    expect(within(main).getByRole('link', { name: 'Compare' }).getAttribute('aria-current')).toBe('page');
    const stops = [...main.querySelectorAll('a[href], button, select, input, [tabindex="0"]')].map((el) => el.getAttribute('aria-label') ?? el.closest('label')?.textContent.trim() ?? el.textContent);
    expect(stops.shift()).toMatch(/^Scores read /);
    expect(stops).toEqual(['Refresh', 'Catalogue', 'Compare', 'Routing & capacity', 'My performance', 'Edit selection · up to 4', 'Comparison basis', 'Benchmark version', 'Benchmark comparison', 'Published cost', 'Example task', 'Cache hit', 'Workers']);
  });
});
