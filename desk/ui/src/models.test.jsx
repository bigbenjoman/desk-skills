// Every model, plan, score and source here is made up. The shapes are GET /api/models's (desk-ui-models.mjs),
// which tests/test_desk_ui_models.mjs checks on the server's side.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Models } from './models.jsx';
import { CREDIT_SITES, dayText, effortWhy, FIELDS, inScope, linkOf, measuredElsewhere, readText, rowsOf } from './models-catalogue.js';
import { eligibility, factsOf, rationale } from './models-route.js';
import { ageText, commandOf, nextCheck, recoveredText, sourceNotice } from './models-sources.js';
import { ARENA, model, modelsAt, open, route, SOURCE, unmeasured } from './models.fixture.js';
import { client, KEPT_HEADER, readPages } from './resources.js';
import { json, stubServer } from './test-server.js';

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const LISTED = '2026-12-22T07:00:00Z', RESETS = '2026-12-28T17:00:00Z';
const { ago, inHours, page, effort, run, source, sourcesBody, listing, access, full, window: allowance, seen, detailOf, ...bodies } = modelsAt(NOW, { listed: LISTED, resets: RESETS });

// Best first, as the server gives them: Pro and Swift can be run, Rival cannot, Banned may never be, Bare has no score.
const PRO = () => model('Pro 5', [effort('medium', 58, 1.64, 14.9, 74), effort('max', 60, 10.92, 66, 53), unmeasured('low')], { desk_default: 'medium', rank: 2 });
const SWIFT = () => model('Swift 2', [effort('high', 49, 0.43, 19.4, 62, { harness: 'Glint CLI', cost_caveat: true })], { publisher: 'Harbour', weights: 'open', weight_licence: 'MIT', routes: [route('opencode-go', { region: 'us' })], rank: 3 });
const RIVAL = () => model('Rival 9', [effort('high', 70, 0.2, 5, 100)], { runnable: false, routes: [], rank: 1 });
const BANNED = () => model('Fable X', [effort('high', 69, 0.3, 6, 99)], { runnable: false, prohibited: true, routes: [], rank: 1 });
const BARE = () => model('Bare 1', [unmeasured('high')], { rank: null, routes: [route('codex')] });
const rankedBody = (order = 'balance', items = [RIVAL(), BANNED(), PRO(), SWIFT(), BARE()], more = {}) => bodies.rankedBody(order, items, more);
const LOCALS = () => [
  open('Nano', 31, run('passes')), open('Quick', null, run('fast_no_score', { total_tokens_per_second: 694, tokens_per_second_each: 86.75, context_gb: null, memory_gb: 100, weights_gb: 100 })),
  open('Swift 2', 49, run('too_slow', { total_tokens_per_second: 114.7, tokens_per_second_each: 14.3375, at_most: true, tested_agents: 64, weights_gb: 152, context_gb: 19, memory_gb: 171 })),
  open('Four', 37, run('not_tested', { total_tokens_per_second: 116.6, tokens_per_second_each: null, tested_agents: 4, weights_gb: 186, context_gb: null, memory_gb: 186 })),
  open('Untried', 36, run('not_tested', { total_tokens_per_second: null, tokens_per_second_each: null, tested_agents: null, weights_gb: 16, context_gb: null, memory_gb: 16 })),
  open('Vague', 35, run('not_tested', { context_gb: null, memory_gb: 59 })),
  open('Huge', 49, run('too_big', { total_tokens_per_second: null, tokens_per_second_each: null, tested_agents: null, weights_gb: 552, context_gb: null, memory_gb: 552 })),
];
const localBody = (items = LOCALS(), arena = null) => bodies.localBody(items, arena);

// One model as GET /api/models/<id> gives it: Pro 5 on two efforts of a plan and through a gateway no plan covers.
const GATEWAY = () => full('gateway', 'claude', { provider: 'vercel-ai-gateway', path: 'glint/models/pro-5', effort: 'medium', region: null, context: null, harness_version: null, covered: false, runnable: false, plans: [], quota: null, held: ['no_entitlement'],
  entitlements: [], missing: { region: 'not_published', context: 'not_observed', harness_version: 'not_applicable' },
  listings: [listing('gateway', { source: { site: 'gateway.example', licence: 'Example terms', attribution: 'Example Gateway' }, currency: 'USD', input: 4e6, output: 2e7, cache_read: 2e5, missing: { cache_write: 'not_published' } })] });
const DETAIL = () => detailOf(PRO(), {
  routes: [GATEWAY(), full('max', 'claude', { effort: 'max', path: 'claude/pro-5' }), full('medium', 'claude', { effort: 'medium', path: 'claude/pro-5', last_start: '2026-12-22T07:57:00Z', list_price: { currency: 'USD', prices: { input: 4e6, cache_read: 5e4, output: 2e7 }, over: { above: 100000, prices: {} } } })],
  pools: [{ id: 'pool', provider: 'anthropic', routes: ['max', 'medium', 'another'], windows: [allowance('weekly', 40), allowance('five_hour', 9, { model_ids: ['someone else'] })] }],
  observations: [seen('coding_index', 58, 'points'), seen('coding_index.terminal', 61, 'points'), seen('tokens_per_task', 1240000, 'tokens', { token_class: 'input' }), seen('tokens_per_task', 41000, 'tokens', { token_class: 'output' }),
    seen('coding_index.terminal', 12, 'points', { harness_version: '2.0.1' }), seen('coding_index.terminal', 99, 'points', { effort: 'max' })] });
const detailBody = (change = {}) => page([{ ...DETAIL(), ...change }]);
const serve = ({ ranked = rankedBody, local = localBody, sources = sourcesBody, detail = detailBody } = {}) => vi.fn(async (url) => {
  if (url.startsWith('/api/sources')) return json(sources());
  if (url.startsWith('/api/models/')) return json(detail());
  const q = new URL(url, 'http://desk').searchParams;
  return json(q.get('view') === 'local' ? local() : ranked(q.get('order')));
});
async function show(path = '/models', server = {}) {
  const get = serve(server), go = vi.fn();
  const view = render(<Models path={path} go={go} get={get} snapshot={{ models: { v: 1, rev: 1, scope: 'acme' } }} />);
  await waitFor(() => expect(screen.queryByText('Loading model scores…')).toBeNull());
  return { get, go, ...view };
}
const rows = () => [...document.querySelectorAll('tr[data-row]')];
const names = () => rows().map((r) => r.dataset.row);
const rowOf = (id) => rows().find((r) => r.dataset.row === id);
const cells = (tr) => [...tr.children].map((c) => c.textContent);
const scope = (value) => fireEvent.change(screen.getByLabelText('Which models'), { target: { value } });

beforeEach(() => { window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })); });
afterEach(() => { cleanup(); delete window.desk; sessionStorage.clear(); });

describe('AC1 finding a model', () => {
  const many = () => Array.from({ length: 5000 }, (_, i) => {
    const scored = i < 4500;
    return model(`Model ${i}`, [scored ? effort(['low', 'high', 'max'][i % 3], 60 - i / 100, 1 + i / 1000, 10, Math.max(0, 100 - i / 50)) : unmeasured('high')],
      { rank: scored ? i + 1 : null, publisher: `Maker ${i % 40}`, routes: [route(i % 2 ? 'claude' : 'codex', { region: i % 5 ? 'eu' : 'us' })] });
  });

  it('a filter over 5,000 warm rows stays under 100 ms at p95, in the order they came, those with no score last', () => {
    const items = many(), local = new Map();
    const asks = [{ query: 'maker 7' }, { filters: { region: 'us' } }, { filters: { effort: 'High', max: '3' } }, { query: '1', filters: { provider: 'OpenAI' } }, {}];
    rowsOf(inScope(items, 'mine', local), { filters: { effort: 'High' } });
    const took = Array.from({ length: 100 }, (_, i) => { const t = performance.now(); rowsOf(inScope(items, 'mine', local), { fx: { USD: { gbp: 1 } }, now: NOW, ...asks[i % asks.length] }); return performance.now() - t; }).sort((a, b) => a - b);
    expect(took[94]).toBeLessThan(100);
    for (const ask of asks) {
      const got = rowsOf(items, { fx: { USD: { gbp: 1 } }, now: NOW, ...ask });
      expect(got.length).toBeGreaterThan(0);
      const at = got.map((r) => items.indexOf(r.m));
      expect(at).toEqual([...at].sort((a, b) => a - b));
      const firstBare = got.findIndex((r) => r.best.score == null);
      if (firstBare >= 0) expect(got.slice(firstBare).every((r) => r.best.score == null)).toBe(true);
    }
  });

  it('a row keeps its own element as the search narrows and widens, and a long list is drawn a part at a time', async () => {
    const items = many();
    await show('/models', { ranked: () => rankedBody('balance', items) });
    expect(rows()).toHaveLength(40);
    expect(document.querySelector('[data-count]').textContent).toBe('5000 models');
    const kept = rowOf('Model 1');
    const search = screen.getByLabelText('Find a model');
    fireEvent.change(search, { target: { value: 'model 1' } });
    expect(rowOf('Model 1')).toBe(kept);
    fireEvent.change(search, { target: { value: '' } });
    expect(rowOf('Model 1')).toBe(kept);
    fireEvent.click(screen.getByRole('button', { name: 'Show 40 more of 5000' }));
    expect(rows()).toHaveLength(80);
  });

  it('the search reads the model, its maker and its plan, and one that matches nothing says so and clears', async () => {
    await show();
    const search = screen.getByLabelText('Find a model');
    for (const [text, want] of [['swift', ['Swift 2']], ['harbour', ['Swift 2']], ['claude plan', ['Pro 5']]]) {
      fireEvent.change(search, { target: { value: text } });
      expect(names()).toEqual(want);
    }
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    expect(document.querySelector('[data-count]').textContent).toBe('0 models');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(names()).toEqual(['Pro 5', 'Swift 2', 'Bare 1']);
  });

  it('the filter panel offers what the catalogue holds, combines what is chosen, and gives focus back', async () => {
    await show();
    const button = screen.getByRole('button', { name: 'Filters' });
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Filter catalogue' });
    expect([...dialog.querySelectorAll('label')].map((l) => l.firstChild.textContent)).toEqual(['Availability', 'Provider', 'Subscription', 'Weight licence', 'Effort', 'Measured in', 'Capability', 'Region', 'Benchmark version', 'Freshness', 'Most API £ a task']);
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Availability'));
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    fireEvent.change(within(dialog).getByLabelText('Weight licence'), { target: { value: 'MIT' } });
    fireEvent.change(within(dialog).getByLabelText('Region'), { target: { value: 'us' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show matches' }));
    expect(names()).toEqual(['Swift 2']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filters (2)' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(names()).toEqual(['Swift 2']);
  });

  it('a filter on an effort or a price shows each model at its best effort among those that meet it', () => {
    const fx = { USD: { gbp: 0.78 } };
    expect(rowsOf([PRO(), SWIFT()], { filters: { effort: 'Max' }, fx }).map((r) => [r.m.id, r.best.effort])).toEqual([['Pro 5', 'max']]);
    expect(rowsOf([PRO(), SWIFT()], { filters: { max: '1' }, fx }).map((r) => r.m.id)).toEqual(['Swift 2']);
    // A plan on one route and a region on another are not a way to run it.
    const split = model('Split', [effort('high', 50, 1, 10, 50)], { routes: [route('claude', { region: 'eu' }), route('codex', { region: 'us' })] });
    expect(rowsOf([split], { filters: { provider: 'Anthropic', region: 'us' } })).toEqual([]);
    expect(rowsOf([split], { filters: { provider: 'OpenAI', region: 'us' } })).toHaveLength(1);
  });

  it('rows a filter re-sorts go by the exact score, where two shown alike are not the same', () => {
    const near = (id, high, low) => model(id, [effort('high', 60, 1, 10, 90, { exact: high }), effort('low', 50, 1, 10, 80, { exact: low })]);
    expect(rowsOf([near('A', 90.004, 80.001), near('B', 90.003, 80.002)], { filters: { effort: 'Low' } }).map((r) => r.m.id)).toEqual(['B', 'A']);
  });

  it('a catalogue of several pages is read to its end, and from its start again when it changes on the way', async () => {
    const page = (items, next) => json({ items, next, state: 'current' });
    const answers = [page([1], 'a'), json({ error: { code: 'cursor_stale' } }, 409), page([1, 2], 'b'), json({ error: { code: 'rate_limit' } }, 429), page([3], null)];
    const get = vi.fn(async () => answers.shift());
    const got = await readPages(get, '/api/models?order=balance', { waitMs: 1 });
    expect(got.body.items).toEqual([1, 2, 3]);
    expect(get.mock.calls.map(([u]) => u.split('cursor=')[1])).toEqual([undefined, 'a', undefined, 'b', 'b']);
    const no = vi.fn(async () => json({ error: { code: 'cursor_stale', message: 'moved' } }, 409));
    expect(await readPages(no, '/api/models?x')).toMatchObject({ ok: false, error: 'moved' });
    expect(no).toHaveBeenCalledTimes(3);
  });
});

describe('AC2 what can be run', () => {
  it('My models is the default, and each row names the plan that covers it and the harness it was measured in', async () => {
    await show();
    expect(screen.getByLabelText('Which models').value).toBe('mine');
    expect(names()).toEqual(['Pro 5', 'Swift 2', 'Bare 1']);
    expect(rowOf('Pro 5').querySelector('[data-runs-on]').textContent).toBe('Claude plan');
    expect(rowOf('Swift 2').querySelector('[data-runs-on]').textContent).toBe('OpenCode GoMeasured in Glint CLI');
  });

  it('one with no plan, one held and one desk may never run say so, and none is the pick', async () => {
    const held = model('Held 3', [effort('high', 68, 0.3, 6, 98)], { runnable: false, routes: [route('codex', { runnable: false, held: ['rolled_back'] })] });
    const lapsed = model('Lapsed 4', [effort('high', 67, 0.3, 6, 97)], { runnable: false, routes: [route('claude', { covered: false, runnable: false,plans: [], held: ['subscription_off'] })] });
    await show('/models', { ranked: () => rankedBody('balance', [RIVAL(), BANNED(), held, lapsed, PRO()]) });
    scope('all');
    const on = (id) => rowOf(id).querySelector('[data-runs-on]').textContent;
    expect(['Rival 9', 'Fable X', 'Held 3', 'Lapsed 4', 'Pro 5'].map(on)).toEqual(['No plan', 'Not allowed', 'Codex planHeld by its source’s list', 'No plan', 'Claude plan']);
    expect(document.querySelector('[data-pick]').dataset.pick).toBe('Pro 5');
  });

  it('one that can be run on one plan and is held on another names, and is found by, only the first', async () => {
    const both = model('Both 6', [effort('high', 50, 1, 10, 50)], { routes: [route('claude'), route('codex', { runnable: false, held: ['rolled_back'] })] });
    await show('/models', { ranked: () => rankedBody('balance', [both]) });
    expect(rowOf('Both 6').querySelector('[data-runs-on]').textContent).toBe('Claude plan');
    expect(['Anthropic', 'OpenAI'].map((provider) => rowsOf([both], { filters: { provider } }).length)).toEqual([1, 0]);
    expect(rowsOf([both], { query: 'codex plan' })).toEqual([]);
  });

  it('with none to run it picks nothing, says why and offers the measured ones', async () => {
    await show('/models', { ranked: () => rankedBody('balance', [RIVAL()]) });
    expect(document.querySelector('[data-pick]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all measured models' }));
    expect(names()).toEqual(['Rival 9']);
    expect(document.querySelector('[data-pick]')).toBeNull();
  });
});

describe('AC3 the table by keyboard', () => {
  it('it is a region the keyboard can scroll, and every control in it has a name', async () => {
    await show();
    const region = screen.getByRole('region', { name: 'Models, best first' });
    expect(region.tabIndex).toBe(0);
    expect(within(region).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))).toEqual(['Compare Pro 5', 'Compare Swift 2', 'Compare Bare 1']);
    expect(within(region).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Pro 5 · Medium, route details', 'Hide efforts for Pro 5', 'Pro 5 at Low, route details', 'Pro 5 at Max, route details',
      'Swift 2 · High, route details', 'Bare 1, route details']);
  });

  it('a picked row stays picked through another order and choice, a fifth is refused with why, and Compare opens', async () => {
    const items = ['A', 'B', 'C', 'D', 'E'].map((id, i) => model(id, [effort('high', 50 - i, 1, 10, 90 - i)], { rank: i + 1 }));
    const { go } = await show('/models', { ranked: (order) => rankedBody(order, items) });
    const box = (id) => screen.getByLabelText(`Compare ${id}`);
    const refused = () => document.querySelector('[data-refused]').textContent;
    expect(screen.getByRole('button', { name: 'Compare (0)' }).disabled).toBe(true);
    for (const id of ['A', 'C', 'D', 'E']) fireEvent.click(box(id));
    expect(refused()).toBe('');
    fireEvent.click(box('B'));
    expect([box('B').checked, refused()]).toEqual([false, 'You can compare up to 4 models. Untick one to add B.']);
    box('C').focus();
    fireEvent.click(screen.getByRole('button', { name: 'Speed first' }));
    await waitFor(() => expect(document.querySelector('[data-weights]').textContent).toContain('time 60%'));
    expect(box('C').checked).toBe(true);
    expect(document.activeElement).toBe(box('C'));
    fireEvent.click(box('E'));
    expect(refused()).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Compare (3)' }));
    expect(go).toHaveBeenCalledWith('/models/compare');
    expect(names()).toHaveLength(5);
  });
});

describe('AC4 AC5 AC9 the ranking', () => {
  it('the best model you can run is at the top with its figures, and each model has one row at its best effort', async () => {
    await show();
    const pick = document.querySelector('[data-pick]');
    expect(within(pick).getByRole('heading').textContent).toBe('Pro 5 at Medium');
    expect(pick.textContent).toContain('Best balance');
    expect(pick.textContent).toContain('2 points below the top score of 60, for 85% less cost and 77% less time.');
    expect(cells(rowOf('Pro 5')).slice(1, 5)).toEqual(['74.0', '58', '£1.28', '14.9 min']);
    expect(rowOf('Pro 5').textContent).toContain('Pro 5 · MediumGlint · Desk default');
    expect(rows()).toHaveLength(3);
  });

  it('another order asks the server for it, and re-ranks the pick, the rows and the weights shown', async () => {
    const cheapest = () => ({ ...SWIFT(), efforts: [effort('high', 49, 0.43, 19.4, 88)] });
    const swapped = (order) => rankedBody(order, order === 'cost' ? [cheapest(), PRO()] : [PRO(), SWIFT()]);
    const { get } = await show('/models', { ranked: swapped });
    expect(document.querySelector('[data-weights]').textContent).toBe('Coding 50%, cost 25%, time 25%');
    fireEvent.click(screen.getByRole('button', { name: 'Cost first' }));
    await waitFor(() => expect(names()).toEqual(['Swift 2', 'Pro 5']));
    expect(get.mock.calls.some(([u]) => u.includes('order=cost') && u.includes('harness=any'))).toBe(true);
    expect(document.querySelector('[data-pick]').dataset.pick).toBe('Swift 2');
    expect(document.querySelector('[data-weights]').textContent).toBe('Coding 30%, cost 60%, time 10%');
    expect(screen.getByRole('button', { name: 'Cost first' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('AC9 the source is credited, the cost is the API price, and a caveat is marked and explained', async () => {
    await show();
    const credit = document.querySelector('[data-credit]');
    expect(credit.textContent).toBe('Coding index v2.1, cost and time from Example Bench. Cost is the API price at 1 USD = £0.78, the rate on 23 Dec 2026, not what your plan charges. Desk never runs Fable. Closed means the weights aren’t released. * Example Bench marks this cost with a caveat.');
    expect(cells(rowOf('Swift 2'))[3]).toBe('£0.34*');
    expect(within(credit).queryByRole('link')).toBeNull();
    expect(document.querySelector('[data-scores-read]').textContent).toMatch(/^Scores read \d+ \w+ \d{4}$/);
  });

  it('AC9 a credit links only to a site the shell opens, and the shell opens every one it links to', async () => {
    window.desk = { openExternal: vi.fn() };
    const known = { ...SOURCE, site: 'artificialanalysis.ai', attribution: 'Artificial Analysis' };
    await show('/models', { ranked: () => rankedBody('balance', [model('Pro 5', [effort('medium', 58, 1.64, 14.9, 74, { source: known })])]) });
    fireEvent.click(screen.getByRole('link', { name: 'Artificial Analysis' }));
    expect(window.desk.openExternal).toHaveBeenCalledWith('https://artificialanalysis.ai/');
    const shell = await import('../../shell/app.mjs');
    for (const site of ['github.com', ...CREDIT_SITES]) expect(await shell.externalUrl(linkOf(site))).toBe(`https://${site}/`);
    expect(CREDIT_SITES).toEqual(shell.CREDIT_SITES);
    expect(linkOf('bench.example')).toBeNull();
  });
});

describe('DS-2144 the recommendation follows what is shown', () => {
  const picked = () => { const pick = document.querySelector('[data-pick]'); return pick && within(pick).getByRole('heading').textContent; };
  const search = (value) => fireEvent.change(screen.getByLabelText('Find a model'), { target: { value } });
  const filter = (values) => {
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const dialog = screen.getByRole('dialog', { name: 'Filter catalogue' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear filters' }));
    for (const [label, value] of Object.entries(values)) fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show matches' }));
  };
  const tinted = () => [...document.querySelectorAll('tr.bg-pick')].map((r) => r.dataset.row ?? r.dataset.effort);
  // Its best effort is on no route, or on one that says no effort of its own.
  const EDGE = (...more) => model('Edge 3', [effort('max', 65, 5, 40, 95), effort('low', 50, 1, 10, 60)], { routes: [route('claude', { effort: 'low' }), ...more] });

  it('AC1 a search, a cost limit and an effort each leave the best of the rest, and clearing them brings the first back', async () => {
    await show();
    expect(picked()).toBe('Pro 5 at Medium');
    search('swift');
    expect([picked(), tinted()]).toEqual(['Swift 2 at High', ['Swift 2']]);
    search('');
    filter({ 'Most API £ a task': '1' });
    expect(picked()).toBe('Swift 2 at High');
    filter({ Effort: 'Max' });
    expect(picked()).toBe('Pro 5 at Max');
    filter({});
    expect(picked()).toBe('Pro 5 at Medium');
  });

  it('AC1 a filter on a route leaves only the efforts that route runs', async () => {
    const split = model('Split', [effort('high', 60, 2, 20, 80), effort('low', 50, 1, 10, 60)], { routes: [route('claude', { effort: 'high', region: 'eu' }), route('codex', { effort: 'low', region: 'us' })] });
    await show('/models', { ranked: () => rankedBody('balance', [split, PRO()]) });
    expect(picked()).toBe('Split at High');
    filter({ Region: 'us' });
    expect(picked()).toBe('Split at Low');
  });

  it('AC2 with no ranked model left that can be run there is none, whichever models are shown', async () => {
    await show();
    search('bare');
    expect([names(), picked()]).toEqual([['Bare 1'], null]);
    scope('all');
    search('rival');
    expect([names(), picked()]).toEqual([['Rival 9'], null]);
    search('nothing like it');
    expect(picked()).toBeNull();
  });

  it('AC9 a best effort no route can run is passed over, for another model or for the effort that can be', async () => {
    await show('/models', { ranked: () => rankedBody('balance', [EDGE(route('codex', { effort: null })), PRO()]) });
    expect([names(), picked()]).toEqual([['Edge 3', 'Pro 5'], 'Pro 5 at Medium']);
    expect(document.querySelector('[data-pick]').textContent).toContain('2 points below the top score of 60,');
    search('edge');
    expect(picked()).toBe('Edge 3 at Low');
    // Its own row is marked while it shows, and its model's once it is folded away.
    expect(tinted()).toEqual(['low']);
    fireEvent.click(screen.getByRole('button', { name: 'Hide efforts for Edge 3' }));
    expect(tinted()).toEqual(['Edge 3']);
  });

  it('AC9 one whose route at its best effort is held is passed over too', async () => {
    await show('/models', { ranked: () => rankedBody('balance', [EDGE(route('claude', { id: 'held', effort: 'max', runnable: false, held: ['rolled_back'] }))]) });
    expect(picked()).toBe('Edge 3 at Low');
  });

  it('AC10 one measured in another tool than it is run in names both, and no other does', async () => {
    await show();
    const note = () => document.querySelector('[data-measured-in]')?.textContent ?? null;
    expect(note()).toBeNull();
    search('swift');
    expect(note()).toBe('Measured in Glint CLI. Desk runs it in OpenCode.');
    const [e, on] = [effort('high', 50, 1, 10, 50), [route('claude')]];
    expect([measuredElsewhere({ e, on }), measuredElsewhere({ e: { ...e, harness: null }, on })]).toEqual(['', '']);
  });

  it('AC4 AC5 AC6 AC7 each order heads the score column with its own name, and only its own weights show', async () => {
    await show();
    const group = screen.getByRole('group', { name: 'Rank by' }), at = () => [document.querySelectorAll('th[scope="col"]')[1].textContent, document.querySelector('[data-weights]').textContent, document.querySelector('[data-pick] .font-medium').textContent];
    expect(within(group).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Balanced', 'true'], ['On my plans', 'false'], ['Quality first', 'false'], ['Cost first', 'false'], ['Speed first', 'false']]);
    for (const [name, weights, title] of [['Balanced', 'Coding 50%, cost 25%, time 25%', 'Best balance'], ['On my plans', 'Coding 67%, time 33%', 'Best on your plans'], ['Quality first', 'Coding 80%, cost 10%, time 10%', 'Best for quality'],
      ['Cost first', 'Coding 30%, cost 60%, time 10%', 'Best on a budget'], ['Speed first', 'Coding 30%, cost 10%, time 60%', 'Best for speed']]) {
      fireEvent.click(within(group).getByRole('button', { name }));
      await waitFor(() => expect(at()).toEqual([`${name}Out of 100`, weights, title]));
    }
  });

  it('AC4 on your plans the reason given says nothing of the API cost, even where there is none', async () => {
    await show('/models', { ranked: (order) => rankedBody(order, [model('Plain 4', [effort('medium', 58, null, 15, 74), effort('max', 60, null, 60, 53)])]) });
    fireEvent.click(screen.getByRole('button', { name: 'On my plans' }));
    await waitFor(() => expect(document.querySelector('[data-pick]').textContent).toContain('2 points below the top score of 60, for 75% less time.'));
  });

  it('AC8 two scores that round to the same whole number each show one decimal place', async () => {
    await show('/models', { ranked: () => rankedBody('balance', [model('A', [effort('high', 60, 1, 10, 60.41)]), model('B', [effort('high', 59, 1, 10, 59.58)])]) });
    expect(['A', 'B'].map((id) => cells(rowOf(id))[1])).toEqual(['60.4', '59.6']);
  });
});

describe('AC6 every effort', () => {
  it('a row opens to each other effort in order, one with no result reading Not measured', async () => {
    await show();
    const efforts = () => [...document.querySelectorAll('tr[data-effort]')].map(cells);
    expect(efforts()).toEqual([['Low', 'No score', 'Not measured', '–', '–', '', ''], ['Max', '53.0', '60', '£8.52', '1.1 hours', '', '']]);
    fireEvent.click(screen.getByRole('button', { name: 'Hide efforts for Pro 5' }));
    expect(efforts()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Show efforts for Pro 5' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('Effort levels shows the models you can run at every effort, the best balance marked in words too', async () => {
    await show('/models/efforts');
    expect(names()).toEqual(['Pro 5', 'Swift 2', 'Bare 1']);
    expect([...document.querySelectorAll('th[scope="col"]')].map((t) => t.textContent)).toEqual(['Model', 'Low', 'Medium', 'High', 'XHigh', 'Max']);
    expect(cells(rowOf('Pro 5')).slice(1)).toEqual(['Not measured', '58, best balance£1.2814.9 min', 'Not measured', 'Not measured', '60£8.521.1 hours']);
    expect(rowOf('Swift 2').textContent).toContain('Open weights, 8 local agents: too slow');
    expect(document.querySelectorAll('[data-best]')).toHaveLength(1);
    expect(document.querySelector('main').textContent).toContain('Pro 5 at Max costs 6.7 times as much as at Medium, for 2 more points.');
    expect(document.querySelector('[data-credit]').textContent).toContain('Coding counts for 50% of the balance, cost 25% and time 25%.');
  });
});

describe('AC6 what the highest effort costs', () => {
  it('is never read from a result with no effort set', () => {
    const [medium, max, unset] = [effort('medium', 50, 1, 10, 70), effort('max', 52, 8, 50, 40), effort(null, 51, 3, 20, 60)];
    expect(effortWhy([model('Pro 5', [medium, unset, max])])).toBe('Pro 5 at Max costs 8 times as much as at Medium, for 2 more points.');
    expect(effortWhy([model('Pro 5', [medium, unset])])).toBe('');
    expect(effortWhy([model('Pro 5', [unset, max])])).toBe('');
  });
});

describe('AC7 eight agents on one Mac', () => {
  it('each open-weight model shows its licence, memory, speeds and verdict, and only one tested at 8 passes', async () => {
    await show('/models/local');
    const got = Object.fromEntries(rows().map((r) => [r.dataset.row, cells(r)]));
    expect(got.Nano).toEqual(['NanoMIT', '31', 'No score', '59 GB + 12 GB context of 2564-bit', '24195 in total', 'Passes']);
    expect(got['Swift 2'].slice(4)).toEqual(['Under 15115 in total, 64 at once', 'Too slow']);
    expect(got.Four.slice(4)).toEqual(['29 with 4117 in total, 4 at once', 'Not tested at 8']);
    expect(got.Untried.slice(4)).toEqual(['No test found', 'Not tested']);
    expect(got.Vague.slice(4)).toEqual(['24195 in total', 'Memory not known']);
    expect(got.Quick.slice(1)).toEqual(['No score', 'No score', '100 GB of 2564-bit', '86694 in total', 'Fast, no index']);
    expect(got.Huge.slice(3)).toEqual(['552 GB, over 2564-bit', 'Won’t load', 'Too big']);
    const said = document.querySelector('[data-said]').textContent;
    expect(said).toContain('Nano is the only model that passes');
    expect(said).toContain('It gives 8 agents about 24 tokens a second each. Its coding index is 31, against 58 for Pro 5 at Medium. Quick is faster but has no index.');
  });

  it('DS-2043 a speed measured on another Mac names it, under the speed and in the headline', async () => {
    const elsewhere = { host: 'Mac Studio M5 Ultra 512 GB', host_gb: 512 };
    await show('/models/local', { local: () => localBody([open('Nano', 31, run('passes', elsewhere)), open('Bare Host', 30, run('too_slow', { host: 'A borrowed Mac', host_gb: null })), open('Untested', 29, run('not_tested', { ...elsewhere, total_tokens_per_second: null, tokens_per_second_each: null, tested_agents: null }))]) });
    expect(['Nano', 'Bare Host', 'Untested'].map((id) => cells(rowOf(id))[4])).toEqual(['24195 in totalOn a 512 GB Mac', '24195 in totalOn A borrowed Mac', 'No test found']);
    expect(document.querySelector('[data-said]').textContent).toContain('about 24 tokens a second each, tested on a 512 GB Mac. Its coding index');
  });

  it('DS-2043 the fast models with no index are counted, by their family where they share one', async () => {
    const fast = (id, each) => open(id, null, run('fast_no_score', { tokens_per_second_each: each }));
    const said = async (items) => { client.clear(); await show('/models/local', { local: () => localBody(items) }); const text = document.querySelector('[data-said]').textContent; cleanup(); return text; };
    expect(await said([open('Nano', 31, run('passes')), fast('Qwen4-35B', 64), fast('Qwen3.8-27B', 58), fast('Qwen Slow', 21)])).toContain('Two Qwen models are faster but have no index.');
    expect(await said([open('Nano', 31, run('passes')), fast('Qwen4-35B', 64), fast('Other 2', 58)])).toContain('Two models are faster but have no index.');
    expect(await said([fast('Qwen4-35B', 64)])).toContain('No model passes yetQwen4-35B is fast enough but has no index.');
  });

  it('DS-2043 the credit line names whose sizes and speeds they are, links to each, and gives the context each agent had', async () => {
    window.desk = { openExternal: vi.fn() };
    const from = { source: { site: 'github.com', licence: 'Apache 2.0', attribution: 'inferd' }, size_source: { site: 'huggingface.co', licence: 'x', attribution: 'Hugging Face' }, context_per_agent: 16384 };
    const untested = { ...from, source: from.size_source, total_tokens_per_second: null, tokens_per_second_each: null, tested_agents: null, context_per_agent: null };
    await show('/models/local', { local: () => localBody([open('Nano', 31, run('passes', from)), open('Huge', 49, run('too_big', { ...untested, weights_gb: 397, context_gb: null, memory_gb: 397 }))]) });
    const credit = document.querySelector('[data-credit]');
    expect(credit.textContent).toContain('Sizes from Hugging Face, speeds from inferd. The speed tests gave each agent 16,384 tokens of context. Coding agents usually hold more, so expect less. Where no context is shown, it comes on top.');
    fireEvent.click(within(credit).getByRole('link', { name: 'inferd' }));
    expect(window.desk.openExternal).toHaveBeenCalledWith('https://github.com/Incept5-AI/inferd');
  });

  it('a run that does not say how many agents it had shows its total alone, and never a speed for each', async () => {
    await show('/models/local', { local: () => localBody([open('Loose', 30, run('not_tested', { tested_agents: null, tokens_per_second_each: null }))]) });
    expect(cells(rowOf('Loose')).slice(4)).toEqual(['–195 in total, agents not given', 'Not tested at 8']);
  });

  it('a run with its memory known that names no build says its details are not given', async () => {
    await show('/models/local', { local: () => localBody([open('Unnamed', 30, run('not_tested', { build: null }))]) });
    expect(cells(rowOf('Unnamed')).slice(4)).toEqual(['24195 in total', 'Details not given']);
  });

  it('DS-2042 Arena\'s score and its range have a column of their own, and the credit names Arena, links to it and dates its board', async () => {
    window.desk = { openExternal: vi.fn() };
    const score = { score: 1101.73, low: 1079.78, high: 1123.69, rank: 50 };
    await show('/models/local', { local: () => localBody([open('Both', 31, run('passes'), score), open('Quick', null, run('fast_no_score'), score), open('Neither', null, run('not_tested'))], ARENA) });
    expect([...document.querySelectorAll('th[scope="col"]')].slice(1, 3).map((h) => h.textContent)).toEqual(['Coding indexHigher is better', 'Arena codingScore and range']);
    expect(['Both', 'Quick', 'Neither'].map((id) => cells(rowOf(id)).slice(1, 3))).toEqual([['31', '11021080–1124'], ['No score', '11021080–1124'], ['No score', 'No score']]);
    expect(cells(rowOf('Quick')).at(-1)).toBe('Fast, no index');
    const credit = document.querySelector('[data-credit]');
    expect(credit.textContent).toContain('Arena is for information. Compare scores down a column, never across: each has its own scale. Coding index from Example Bench, for the hosted models. Arena coding from Arena’s board of 23 December 2026, for the hosted models. A compressed copy may score lower.');
    fireEvent.click(within(credit).getByRole('link', { name: 'Arena' }));
    expect(window.desk.openExternal).toHaveBeenCalledWith('https://arena.ai/');
  });

  it('DS-2042 with no board kept the credit says nothing of Arena', async () => {
    await show('/models/local');
    expect(document.querySelector('[data-credit]').textContent).not.toContain('Arena');
  });

  it('its coding indexes are credited from its own read, whatever became of the ranked one', async () => {
    const get = vi.fn(async (url) => (url.includes('view=local') ? json(localBody()) : json({ error: { code: 'read', message: 'no' } }, 500)));
    render(<Models path="/models/local" go={() => {}} get={get} snapshot={snap(1)} />);
    await screen.findByText('Nano is the only model that passes');
    expect(document.querySelector('[data-credit]').textContent).toContain('Coding index from Example Bench, for the hosted models.');
  });

  it('with none passing it says so, and with no open-weight model it says what is missing', async () => {
    await show('/models/local', { local: () => localBody(LOCALS().slice(3)) });
    expect(document.querySelector('[data-said]').textContent).toContain('No model passes yet');
    cleanup();
    const { client } = await import('./resources.js');
    client.clear();
    await show('/models/local', { local: () => localBody([]) });
    expect(screen.getByText('No open-weight models yet')).toBeTruthy();
  });

  it('the Ranked view says each model\'s verdict in short, and its choices go by it', async () => {
    await show('/models', { ranked: () => rankedBody('balance', [PRO(), SWIFT(), { ...SWIFT(), id: 'Nano', release: 'Nano' }, { ...SWIFT(), id: 'Huge', release: 'Huge' }]) });
    const local = (id) => rowOf(id).querySelector('[data-local]').textContent;
    await waitFor(() => expect(['Pro 5', 'Swift 2', 'Nano', 'Huge'].map(local)).toEqual(['Closed', 'Too slowUnder 15 tokens/s', 'Passes24 tokens/s each', 'Too big552 GB']));
    scope('fits');
    expect(names()).toEqual(['Swift 2', 'Nano']);
    scope('pass');
    expect(names()).toEqual(['Nano']);
    expect(document.querySelector('[data-pick]').textContent).toContain('Best balance, runs 8 agents on a 256 GB Mac');
  });
});

describe('AC8 the states', () => {
  it('while the scores load it says so, and ranks nothing', () => {
    render(<Models path="/models" go={() => {}} get={() => new Promise(() => {})} snapshot={snap(1)} />);
    expect(screen.getByRole('status').textContent).toBe('Loading model scores…');
    expect(rows()).toEqual([]);
  });

  it('old scores are dated and still shown, from a week on', async () => {
    const aged = (days) => () => { const b = rankedBody(); return { ...b, ranking: { ...b.ranking, scores_read_at: ago(days) } }; };
    await show('/models', { ranked: aged(9) });
    expect(document.querySelector('[data-old]').textContent).toBe('These scores are 9 days old.Rankings may have changed.');
    expect(rows().length).toBeGreaterThan(0);
    cleanup();
    (await import('./resources.js')).client.clear();
    await show('/models', { ranked: aged(6) });
    expect(document.querySelector('[data-old]')).toBeNull();
  });

  it.each([
    ['no snapshot', { state: 'absent', items: [] }, 'No coding scores yet'], ['models with no score', { items: [BARE()] }, 'No coding scores yet'],
    ['a snapshot that cannot be trusted', { state: 'unreadable', items: [] }, 'Desk can’t read its model catalogue'], ['no owner named', { state: 'owner_unset', items: [] }, 'Desk doesn’t know whose models to show'],
  ])('with %s there is no pick, no row and no rank', async (_, more, title) => {
    for (const path of ['/models', '/models/efforts']) {
      await show(path, { ranked: (o) => { const b = rankedBody(o, more.items, more); return { ...b, ranking: { ...b.ranking, scores_read_at: null } }; } });
      expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(title);
      expect([rows().length, document.querySelector('[data-pick]')]).toEqual([0, null]);
      cleanup();
    }
  });

  it('a read the server refuses says why and offers another try', async () => {
    const get = vi.fn(async () => json({ error: { code: 'read', message: 'The catalogue is locked.' } }, 500));
    render(<Models path="/models" go={() => {}} get={get} snapshot={snap(1)} />);
    expect((await screen.findByRole('alert')).textContent).toBe('The catalogue is locked. Try again');
    const before = get.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(before));
  });
});

const notices = () => Object.fromEntries([...document.querySelectorAll('[data-notice]')].map((n) => [n.dataset.notice, n.textContent]));
const live = () => document.querySelector('[data-feed]');
const when = (iso) => readText(iso);
const snap = (rev, sources = 'a') => ({ models: { v: 1, rev, scope: 'acme', sources } });

describe('DS-1890 AC1 the last good copy', () => {
  it('a source that is offline or came back corrupted is dated, and its rows stay', async () => {
    await show('/models', { sources: () => sourcesBody({ codex: { status: 'offline', code: 'timeout' }, claude: { status: 'failed', code: 'invalid_schema' }, gateway: { until: inHours(-2) } }) });
    await waitFor(() => expect(Object.keys(notices())).toEqual(['claude', 'codex', 'gateway']));
    const read = when(inHours(-1));
    expect(notices().codex).toBe(`Codex model list: the provider is offline. Showing the last good copy, read ${read}. Check Health before using its routes. Open Health`);
    expect(notices().claude).toBe(`Claude model list: refresh failed, because the feed’s format changed. The last good copy, read ${read}, is still shown. See the sources`);
    expect(notices().gateway).toContain('this copy is out of date.');
    expect(names()).toEqual(['Pro 5', 'Swift 2', 'Bare 1']);
  });

  it('a catalogue that can no longer be trusted keeps the last one that could, dated, for the same owner alone', async () => {
    let state = 'current';
    const get = serve({ ranked: (o) => (state === 'current' ? rankedBody(o) : rankedBody(o, [], { state, rev: null })) });
    const at = (rev, scope = 'acme') => <Models path="/models" go={() => {}} get={get} snapshot={{ models: { v: 1, rev, scope, sources: 'a' } }} />;
    const { rerender } = render(at(1));
    await waitFor(() => expect(names()).toHaveLength(3));
    state = 'unreadable';
    rerender(at(null));
    await waitFor(() => expect(notices().kept).toMatch(/^Refresh failed, because the saved catalogue doesn’t match its own record\. Showing the last good copy, read \d+ \w+ \d{4}, \d\d:\d\d UTC\. Don’t route by it until a refresh succeeds\. Try again$/));
    expect(names()).toHaveLength(3);
    state = 'current';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(notices().kept).toBeUndefined());
    expect(live().textContent).toContain('The catalogue is read live again.');
    state = 'unreadable';
    rerender(at(null, 'employer'));
    expect(await screen.findByText('Desk can’t read its model catalogue')).toBeTruthy();
    expect(names()).toEqual([]);
  });

  it('with Desk’s server not answering, the rows stay and are said to be a copy', async () => {
    let down = false;
    const up = serve(), get = vi.fn(async (url) => { if (down) throw new TypeError('fetch failed'); return up(url); });
    const { rerender } = render(<Models path="/models" go={() => {}} get={get} snapshot={snap(1)} />);
    await waitFor(() => expect(names()).toHaveLength(3));
    down = true;
    rerender(<Models path="/models" go={() => {}} get={get} snapshot={snap(2)} />);
    await waitFor(() => expect(notices().kept).toMatch(/^Offline\. Showing the last good copy, read .* UTC\. Reconnect to check availability\. Try again$/));
    expect(names()).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(live().textContent).toMatch(/Refresh failed on .* UTC\.$/));
  });

  it('another view or order keeps the last rows and says nothing has recovered until the catalogue is read live', async () => {
    let state = 'current';
    const get = serve({ ranked: (o) => (state === 'current' ? rankedBody(o) : rankedBody(o, [], { state, rev: null })), local: () => (state === 'current' ? localBody() : { ...localBody([]), state, rev: null }) });
    const at = (path, rev) => <Models path={path} go={() => {}} get={get} snapshot={snap(rev)} />;
    client.clear();
    const { rerender } = render(at('/models', 1));
    await waitFor(() => expect(names()).toHaveLength(3));
    state = 'unreadable';
    rerender(at('/models', null));
    await waitFor(() => expect(notices().kept).toMatch(/^Refresh failed/));
    fireEvent.click(screen.getByRole('button', { name: 'Speed first' }));
    await waitFor(() => expect(client.getQueryCache().getAll().some((q) => q.queryKey[0]?.includes('order=speed') && q.state.data?.kept)).toBe(true));
    expect(names()).toHaveLength(3);
    // The rows are the balance's, and are said to be.
    expect(screen.getByRole('button', { name: 'Balanced' }).getAttribute('aria-pressed')).toBe('true');
    expect(notices().kept).toMatch(/Showing the last good copy, read \d+ \w+ \d{4}/);
    rerender(at('/models/sources', null));
    await screen.findByRole('heading', { name: 'Source registry' });
    expect(notices().kept).toMatch(/^Refresh failed/);
    expect(live().textContent).not.toContain('read live again');
    state = 'current';
    rerender(at('/models/sources', 2));
    await waitFor(() => expect(live().textContent).toContain('The catalogue is read live again.'));
    expect(notices().kept).toBeUndefined();
  });

  it('Effort levels drawn from another order’s copy marks no best balance', async () => {
    let down = false;
    const up = serve(), get = vi.fn(async (url) => { if (down) throw new TypeError('fetch failed'); return up(url); });
    client.clear();
    const at = (path) => <Models path={path} go={() => {}} get={get} snapshot={snap(1)} />;
    const { rerender } = render(at('/models'));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Speed first' }));
    await waitFor(() => expect(document.querySelector('[data-weights]').textContent).toContain('time 60%'));
    client.removeQueries({ predicate: (q) => q.queryKey[0]?.includes('order=balance') });
    down = true;
    rerender(at('/models/efforts'));
    await screen.findByText(/This copy was ranked another way/);
    expect(document.querySelector('[data-best]')).toBeNull();
    expect(notices().kept).toMatch(/^Offline\. Showing the last good copy, read /);
  });

  it('a copy the window kept while the server is away carries when it was read', async () => {
    client.clear();
    const up = serve(), readAt = NOW - 3 * HOUR;
    const get = async (url) => { const r = await up(url); return new Response(await r.text(), { status: 200, headers: { [KEPT_HEADER]: String(readAt) } }); };
    render(<Models path="/models" go={() => {}} get={get} snapshot={snap(1)} />);
    await waitFor(() => expect(notices().kept).toContain(`Offline. Showing the last good copy, read ${when(new Date(readAt).toISOString())}.`));
  });

  // A window whose fetch keeps each answer it gave (App.jsx useKeptReads), then loses the server.
  const keeping = (up = serve()) => {
    const kept = new Map(), readAt = NOW - 3 * HOUR, state = { down: false };
    const get = async (url) => {
      if (state.down && !kept.has(url)) throw new TypeError('fetch failed');
      if (!state.down) kept.set(url, await (await up(url)).text());
      return new Response(kept.get(url), { status: 200, headers: state.down ? { [KEPT_HEADER]: String(readAt) } : {} });
    };
    return { get, state, readAt };
  };

  it('a copy read again from what the window kept still stands in for an order never read, with its own date', async () => {
    client.clear();
    const { get, state, readAt } = keeping();
    const first = render(<Models path="/models" go={() => {}} get={get} snapshot={snap(1)} />);
    await waitFor(() => expect(names()).toHaveLength(3));
    first.unmount();
    state.down = true;
    render(<Models path="/models" go={() => {}} get={get} snapshot={snap(1)} />);
    await waitFor(() => expect(notices().kept).toMatch(/^Offline\./));
    fireEvent.click(screen.getByRole('button', { name: 'Speed first' }));
    await waitFor(() => expect(notices().kept).toContain(when(new Date(readAt).toISOString())));
    expect(names()).toHaveLength(3);
  });

  it('one owner’s copy is never shown as another’s, kept by the window or held by it', async () => {
    client.clear();
    const { get, state } = keeping();
    const at = (scope) => <Models path="/models" go={() => {}} get={get} snapshot={{ models: { v: 1, rev: 1, scope, sources: 'a' } }} />;
    const { rerender } = render(at('acme'));
    await waitFor(() => expect(names()).toHaveLength(3));
    state.down = true;
    rerender(at('employer'));
    expect(names()).toEqual([]);
    expect(await screen.findByText('The server didn\'t answer.')).toBeTruthy();
    expect(names()).toEqual([]);
  });

  it('a local read that fails is never given a ranked catalogue in its place', async () => {
    client.clear();
    const up = serve(), get = async (url) => { if (url.includes('view=local')) throw new TypeError('fetch failed'); return up(url); };
    const { rerender } = render(<Models path="/models" go={() => {}} get={get} snapshot={snap(1)} />);
    await waitFor(() => expect(names()).toHaveLength(3));
    rerender(<Models path="/models/local" go={() => {}} get={get} snapshot={snap(1)} />);
    expect(await screen.findByText('The server didn\'t answer.')).toBeTruthy();
  });

  it('nothing is read before the snapshot says whose models they are', () => {
    const get = serve();
    render(<Models path="/models" go={() => {}} get={get} snapshot={null} />);
    expect(screen.getByText('Loading model scores…')).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });
});

describe('DS-1890 AC2 what limits a row', () => {
  const on = (id) => rowOf(id).querySelector('[data-runs-on]').textContent;
  it('an unread or expired quota, a changed price and a retired or unlisted route each say so', async () => {
    const at = (id, more, m = {}) => model(id, [effort('high', 50, 1, 10, 50)], { routes: [route('claude', more)], ...m });
    const items = [at('Unread', { quota: 'unread' }), at('Expired', { quota: 'stale' }), at('Priced', { quota: 'read', price_changed_at: '2026-12-22T08:00:00Z' }), at('Fine', { quota: 'read', price_changed_at: null }),
      at('Old', { runnable: false, held: ['model_retired'], quota: 'unread' }, { lifecycle: 'retired', runnable: false }), at('Dropped', { runnable: false, held: ['not_listed'], quota: 'read' }, { runnable: false }),
      model('Two ways', [effort('high', 50, 1, 10, 50)], { routes: [route('claude', { quota: 'unread' }), route('codex', { quota: 'read' })] })];
    await show('/models', { ranked: () => rankedBody('balance', items) });
    scope('all');
    expect(Object.fromEntries(items.map((m) => [m.id, on(m.id)]))).toEqual({ Unread: 'Claude planQuota unread', Expired: 'Claude planQuota expired', Priced: 'Claude planPrice changed22 Dec 2026', Fine: 'Claude plan',
      Old: 'Claude planRetiredMatch a replacement', Dropped: 'Claude planNot listedMatch a replacement', 'Two ways': 'Claude plan and Codex plan' });
    expect(notices()).toEqual({ 'limit:retired': 'Retired: Old. Match a supported replacement before routing.', 'limit:unlisted': 'No longer listed by their source: Dropped. Match a supported replacement before routing.',
      'limit:price': 'Price changed: Priced. Confirm the tariff before approving a new budget.' });
  });

  it('a retired model is never the pick, and a missing score, index or time is named and has no bar', async () => {
    const retired = model('Old', [effort('high', 90, 1, 1, 100)], { lifecycle: 'retired', runnable: false, weights: 'open' });
    const partial = model('Part', [effort('high', null, 1, 1, null, { time_s: null })], { rank: null });
    await show('/models', { ranked: () => rankedBody('balance', [retired, SWIFT(), partial]) });
    scope('open');
    expect(names()).toEqual(['Old', 'Swift 2']);
    expect(document.querySelector('[data-pick]').dataset.pick).toBe('Swift 2');
    scope('mine');
    expect(cells(rowOf('Part')).slice(1, 5)).toEqual(['No score', 'No index', '£0.78', 'No time']);
    expect(rowOf('Part').children[1].querySelector('[aria-hidden]')).toBeNull();
    expect(rowOf('Swift 2').children[1].querySelector('[aria-hidden]')).toBeTruthy();
  });

  it('a plan with no quota reading says for how many accounts, and where to look', async () => {
    const { go } = await show('/models', { sources: () => sourcesBody({ 'quota:claude': { status: 'unread', short: 1, good_at: null, until: null } }) });
    await waitFor(() => expect(notices()['quota:claude']).toBe('Claude plan quota: no reading for 1 of 2 accounts. Check the account in Usage & costs. Open Usage & costs'));
    fireEvent.click(screen.getByRole('link', { name: 'Open Usage & costs' }));
    expect(go).toHaveBeenCalledWith('/usage');
  });
});

describe('DS-1890 AC3 what is announced', () => {
  it('a limit, a refusal and the recovery each reach a live region that was there before them', async () => {
    let wrong = {};
    const get = serve({ sources: () => sourcesBody(wrong) });
    const at = (sources) => <Models path="/models" go={() => {}} get={get} snapshot={snap(1, sources)} />;
    const { rerender } = render(at('a'));
    await waitFor(() => expect(names()).toHaveLength(3));
    const region = live();
    expect([region.getAttribute('aria-live'), region.getAttribute('aria-atomic'), region.textContent]).toEqual(['polite', 'false', '']);
    wrong = { gateway: { status: 'limited', code: 'http_refused', retry_at: inHours(1) } };
    rerender(at('b'));
    await waitFor(() => expect(notices().gateway).toContain(`the provider is limiting requests (429). Showing the last good copy, read ${when(inHours(-1))}. Retry after ${when(inHours(1))}.`));
    wrong = { gateway: { status: 'refused', code: 'http_refused' } };
    rerender(at('c'));
    await waitFor(() => expect(notices().gateway).toContain('the provider refused Desk’s sign-in.'));
    expect(notices().gateway).toContain('Confirm the approved harness and terms.');
    wrong = {};
    rerender(at('d'));
    await waitFor(() => expect(region.textContent).toBe(`Vercel AI Gateway prices: refresh complete, read ${when(inHours(-1))}. You can go by its prices again.`));
    expect(live()).toBe(region);
  });

  it('a wait that is over says to refresh now, and one never read says there is no earlier copy', () => {
    const s = source('gateway', 'tariffs', { status: 'limited', retry_at: inHours(-0.1), good_at: null });
    expect(sourceNotice(s, NOW).text).toBe('Vercel AI Gateway prices: the provider is limiting requests (429). Desk holds no earlier copy. The wait is over, so refresh it now.');
    expect(sourceNotice({ ...s, status: 'refused', code: 'rights_expired' }, NOW).text).toContain('Desk has no licence in force to use it.');
  });

  it('what each code means, and the step that mends it, is said as itself', () => {
    const say = (id, status, code) => sourceNotice(source(id, id === 'gateway' ? 'tariffs' : 'models', { status, code, good_at: null, until: null }), NOW).text;
    expect(say('codex', 'failed', 'list_unreadable')).toBe('Codex model list: refresh failed, because its own list on this Mac couldn’t be read. Desk holds no copy it can use. Open Codex and sign in, then refresh it.');
    expect(say('gateway', 'failed', 'unreadable')).toBe('Vercel AI Gateway prices: refresh failed, because the saved copy doesn’t match its own record. Desk holds no copy it can use. Its routes stay held until it is restored from a backup.');
    expect(commandOf(source('gateway', 'tariffs', { status: 'failed', code: 'unreadable' }), 'acme', NOW)).toBeNull();
    expect(say('gateway', 'stale', 'rights_changed')).toContain('its recorded licence changed after this copy was read.');
  });

  it('DS-2042 AC7 what failed of Arena\'s scores is said without a word of routes or sign-ins, which none of them has', () => {
    const arena = (status, code = null) => source('arena-coding', 'ratings', { status, code, attribution: 'Arena', site: 'arena.ai' }), read = when(inHours(-1));
    const say = (status, code) => { const { text, action } = sourceNotice(arena(status, code), NOW); return [text, action.to]; };
    expect(say('failed', 'invalid_schema')).toEqual([`Arena coding scores: refresh failed, because the feed’s format changed. The last good copy, read ${read}, is still shown.`, '/models/sources']);
    expect(say('offline', 'timeout')).toEqual([`Arena coding scores: the provider is offline. Showing the last good copy, read ${read}.`, '/models/sources']);
    for (const [status, code] of [['stale', 'catalogue_stale'], ['refused', 'rights_missing'], ['refused', 'http_refused'], ['failed', 'unreadable']]) expect(say(status, code)[0]).not.toMatch(/route|sign-in|harness/);
    expect(commandOf(arena('failed', 'invalid_schema'), 'acme', NOW)).toBe('node ~/.claude/desk/bin/models-catalogue.mjs refresh arena-coding --owner acme');
  });

  it('a price that moved on a route no plan covers is still said, on its row and over the view', async () => {
    const billed = model('Billed', [effort('high', 50, 1, 10, 50)], { runnable: false, routes: [route('claude', { covered: false, runnable: false, plans: [], price_changed_at: '2026-12-22T08:00:00Z' })] });
    await show('/models', { ranked: () => rankedBody('balance', [PRO(), billed]) });
    scope('all');
    expect(rowOf('Billed').querySelector('[data-limit="price"]').textContent).toBe('Price changed22 Dec 2026');
    expect(notices()['limit:price']).toBe('Price changed: Billed. Confirm the tariff before approving a new budget.');
  });

  it('a source put back to an earlier copy is held until it is refreshed, and says so', async () => {
    const held = model('Held 3', [effort('high', 68, 0.3, 6, 98)], { runnable: false, routes: [route('codex', { runnable: false, held: ['rolled_back'], quota: 'read' })] });
    await show('/models', { ranked: () => rankedBody('balance', [held, PRO()]), sources: () => sourcesBody({ codex: { status: 'stale', code: 'rolled_back', until: null } }) });
    await waitFor(() => expect(notices().codex).toBe(`Codex model list: an earlier copy was put back. Showing the last good copy, read ${when(inHours(-1))}. Refresh it before using its routes. See the sources`));
    expect(names()).toEqual(['Pro 5']);
    expect(document.querySelector('[data-pick]').dataset.pick).toBe('Pro 5');
  });

  it('Refresh says it is working and what it came to, and only ever reads what Desk has saved', async () => {
    const { get } = await show();
    const button = screen.getByRole('button', { name: 'Refresh' });
    button.focus();
    const before = get.mock.calls.length;
    fireEvent.click(button);
    expect(button.textContent).toBe('Refreshing…');
    await waitFor(() => expect(live().textContent).toMatch(/^Refresh complete\. Desk’s saved catalogue was read on \d+ \w+ \d{4}, \d\d:\d\d UTC\.$/));
    expect([button.textContent, document.activeElement]).toEqual(['Refresh', button]);
    expect(get.mock.calls.length).toBe(before + 3);
    expect(get.mock.calls.every(([url, o]) => /^\/api\/(models|sources)\?(.*&)?owner=acme$/.test(url) && (o?.method ?? 'GET') === 'GET')).toBe(true);
  });
});

describe('DS-1890 the source registry', () => {
  const registry = () => Object.fromEntries([...document.querySelectorAll('tr[data-source]')].map((r) => [r.dataset.source, cells(r)]));
  it('the header opens it, and each source gives its last good reading, its next check and how it is read', async () => {
    const { go } = await show();
    fireEvent.click(document.querySelector('[data-scores-read]'));
    expect(go).toHaveBeenCalledWith('/models/sources');
    cleanup();
    await show('/models/sources', { sources: () => sourcesBody({ 'scores:bench.example': { good_at: ago(1) }, gateway: { status: 'limited', retry_at: inHours(1) } }) });
    expect(screen.getByRole('heading', { name: 'Source registry' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Catalogue view' })).toBeNull();
    const got = registry(), read = when(inHours(-1));
    expect(got['scores:bench.example']).toEqual(['Example Bench scoresExample terms', `${dayText(ago(1))}1 day old`, 'On release', 'Licensed import']);
    expect(got.claude).toEqual(['Claude model listCredit: Glint', `${read}1 hour old`, `By ${when(inHours(35))}`, 'Claude Code’s own list']);
    expect(got.gateway.slice(1, 3)).toEqual([`${read}1 hour oldRate limited`, `After ${when(inHours(1))}`]);
    expect(got.gateway[3]).toContain('models-catalogue.mjs refresh gateway --owner acme');
    expect(got['quota:claude'][0]).toBe('Claude plan quota');
  });

  it('with no scores it says how a licensed set is imported', async () => {
    await show('/models/sources', { sources: () => ({ ...sourcesBody(), items: [source('scores', 'scores', { status: 'missing', good_at: null, until: null }), source('codex', 'models', { status: 'refused', code: 'rights_missing', good_at: null, until: null })] }) });
    expect(registry().scores).toEqual(['Coding index', 'Not imported', 'When a set is imported', 'Licensed import requiredIn Terminal: node ~/.claude/desk/bin/models-benchmarks.mjs import <file.json> --owner acme']);
    expect(registry().codex[1]).toBe('Never readRefused');
    expect(registry().codex[3]).toContain('First record its licence and attribution');
  });

  const READ = '2026-12-23T00:00:00Z';
  const aa = (good_at) => source('scores:artificialanalysis.ai', 'scores', { good_at, until: null, attribution: 'Artificial Analysis', licence: 'Example terms', site: 'artificialanalysis.ai' });
  it.each(['/models', '/models/compare', '/models/sources'])('DS-1978 AC8 %s says the day the scores were read, with no time', async (path) => {
    await show(path, { ranked: (o) => { const b = rankedBody(o); return { ...b, ranking: { ...b.ranking, scores_read_at: READ } }; }, sources: () => ({ ...sourcesBody(), items: [aa(READ)] }) });
    await waitFor(() => expect(document.querySelector('[data-scores-read]').textContent).toBe('Scores read 23 December 2026'));
    if (path === '/models/sources') expect(registry()['scores:artificialanalysis.ai'][1]).toMatch(/^23 December 2026(Today|\d+ days? old)$/);
    expect(recoveredText([aa(READ)])).toContain('refresh complete, read 23 December 2026.');
  });

  it('DS-1978 AC11 scores a week old are due now, with the command that refreshes them, and younger ones are not', async () => {
    const at = async (days) => {
      client.clear();
      await show('/models/sources', { sources: () => ({ ...sourcesBody(), items: [aa(ago(days))] }) });
      const got = registry()['scores:artificialanalysis.ai'].slice(2);
      cleanup();
      return got;
    };
    expect(await at(7)).toEqual(['Now', 'Licensed importIn Terminal: node ~/.claude/desk/bin/models-scores.mjs refresh <reading.json> --date <YYYY-MM-DD> --owner acme']);
    expect(await at(6)).toEqual(['On release', 'Licensed import']);
    // The command takes one site's readings, so another's scores are imported as a document.
    expect(commandOf(source('scores:bench.example', 'scores', { good_at: ago(8), until: null, site: 'bench.example' }), 'acme', NOW)).toContain('models-benchmarks.mjs import <file.json> --owner acme');
  });

  it('DS-1978 the Freshness filter goes by the day a result was read', () => {
    const fresh = FIELDS.find((f) => f.id === 'fresh');
    expect([6, 7].map((days) => fresh.effort(effort('high', 50, 1, 10, 50, { as_of: ago(days) }), NOW))).toEqual([['Read in the last 7 days'], ['Older']]);
  });

  it('DS-1978 the age of scores with a time of day turns over with the day shown', () => {
    const s = aa('2026-12-23T10:38:00Z'), on = (iso) => [ageText(s, Date.parse(iso)), nextCheck(s, Date.parse(iso))];
    expect(on('2026-12-23T23:59:00Z')).toEqual(['Today', 'On release']);
    expect(on('2026-12-24T00:01:00Z')).toEqual(['1 day old', 'On release']);
    expect(on('2026-12-29T23:59:00Z')).toEqual(['6 days old', 'On release']);
    expect(on('2026-12-30T00:01:00Z')).toEqual(['7 days old', 'Now']);
  });
});

describe('DS-1886 the route drawer', () => {
  const opener = (name = 'Pro 5 · Medium, route details') => screen.getByRole('button', { name });
  const openAt = async (name, server) => {
    const got = await show('/models', server);
    opener(name).focus();
    fireEvent.click(opener(name));
    return { ...got, drawer: screen.getByRole('dialog') };
  };
  const drawn = (drawer) => waitFor(() => { const all = [...drawer.querySelectorAll('[data-route]')]; expect(all.length).toBeGreaterThan(0); return all; });
  const facts = (el, label) => Object.fromEntries([...within(el).getByRole('table', { name: label }).querySelectorAll('tbody tr')].map(cells));
  const said = (li) => li.querySelector('[data-rationale]').textContent;
  const verdict = (li) => li.querySelector('[data-verdict]').textContent;

  it('AC1 each route keeps its whole path and why it is recommended or not, the effort it was opened at first', async () => {
    const { drawer, get } = await openAt();
    const all = await drawn(drawer);
    expect(get.mock.calls.at(-1)[0]).toBe('/api/models/Pro%205?owner=acme');
    expect(within(drawer).getByRole('heading', { level: 2 }).textContent).toBe('Pro 5 · Medium');
    expect(all.map((li) => [li.dataset.route, li.querySelector('h4').textContent, verdict(li)])).toEqual([['medium', 'claude/pro-5', 'Eligible'], ['gateway', 'glint/models/pro-5', 'Not eligible'], ['max', 'claude/pro-5', 'Eligible']]);
    expect(all.map(said)).toEqual(['Recommended: Claude plan · Example plan covers it and Glint lists it, and Medium is this model’s best effort on balance.',
      'Not recommended: no subscription covers this route. Check the plan in Usage & costs before using it.',
      'You can use it: Claude plan · Example plan covers it and Glint lists it. Medium does better on balance, 74.0 against 53.0.']);
  });

  it('AC1 a route says what it runs with, its limits, its prices in pounds and where each comes from', async () => {
    const { drawer } = await openAt();
    const [first, gateway] = await drawn(drawer);
    expect(facts(first, 'Details of claude/pro-5 at Medium')).toEqual({
      Provider: 'Anthropic', Harness: 'Claude Code 2.1.355', Effort: 'Medium', Plan: 'Claude plan · Example plan', 'Region / retention': 'eu · Retention unconfirmed, so no sensitive payloads', Context: '200,000 tokens', Tools: 'Bash', 'Weight licence': 'Closed weights',
      Credentials: 'Your plan’s own sign-in, not tested here', 'Last start': '22 Dec 2026, 07:57 UTC', 'Provider limits': 'Weekly: 40% used, resets 28 Dec 2026, 17:00 UTCShared with 2 other routes',
      '£ per million tokens': 'Fresh input £3.12, cache read £0.039, output with reasoning £15.60Desk’s own API price list, undated. A prompt over 100,000 tokens costs more',
      Provenance: 'Access: subscriptions file, checked 22 Dec 2026, 07:00 UTC, stands until 28 Dec 2026, 17:00 UTCListing: Claude model list, 22 Dec 2026, 07:00 UTC. Example terms', 'Missing evidence': 'None',
    });
    fireEvent.click(within(gateway).getByRole('button', { name: 'Show details' }));
    expect(facts(gateway, 'Details of glint/models/pro-5 at Medium')['£ per million tokens']).toBe('Fresh input £3.12, cache read £0.16, cache write not published, output with reasoning £15.60Vercel AI Gateway prices, 22 Dec 2026');
  });

  it('the benchmark gives the parts and tokens of that very result, and no other harness version’s', async () => {
    const { drawer } = await openAt();
    await drawn(drawer);
    expect(facts(drawer, 'Benchmark result')).toEqual({ 'Coding index': '58', Components: 'Terminal 61', 'Harness / version': 'Claude Code 2.1.300', Tokens: 'Fresh input 1.24m, output 41k', Time: '14.9 min', 'API cost': '£1.28',
      'Plan cost': 'Not estimated. The API cost isn’t what your plan charges.' });
  });

  it('a result with a cost and a time but no index still gives the tokens and harness version its source gave', async () => {
    const costed = [effort('medium', null, 1.64, 14.9, null)];
    const observations = [seen('cost_per_task', 1.64e6, 'micro', { currency: 'USD' }), seen('tokens_per_task', 41000, 'tokens', { token_class: 'output' })];
    const { drawer } = await openAt('Pro 5 · Medium, route details', { ranked: () => rankedBody('balance', [model('Pro 5', costed), SWIFT()]), detail: () => detailBody({ observations }) });
    await drawn(drawer);
    expect(facts(drawer, 'Benchmark result')).toMatchObject({ Components: 'Not in this source', 'Harness / version': 'Claude Code 2.1.300', Tokens: 'Output 41k' });
  });

  it('two accounts on one plan with the very same line each keep it, and neither stays once both are read again', async () => {
    const pool = (id, used) => ({ ...DETAIL().pools[0], id, routes: ['medium'], windows: [{ ...DETAIL().pools[0].windows[0], used }] });
    const both = (used) => detailBody({ pools: [pool('pool', used), pool('second', used)], routes: [full('medium', 'claude', { effort: 'medium', entitlements: [access('a', 'pool'), access('b', 'second')] })] });
    let used = 40;
    const get = serve({ detail: () => both(used) }), at = (rev) => <Models path="/models" go={() => {}} get={get} snapshot={snap(rev)} />;
    const { rerender } = render(at(1));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.click(opener());
    const [only] = await drawn(screen.getByRole('dialog'));
    const weekly = () => within(only).getAllByRole('listitem').map((x) => x.textContent).filter((x) => x.startsWith('Weekly'));
    const line = (n) => `Weekly: ${n}% used, resets 28 Dec 2026, 17:00 UTC`;
    expect(weekly()).toEqual([line(40), line(40)]);
    used = 55;
    rerender(at(2));
    await waitFor(() => expect(weekly()).toEqual([line(55), line(55)]));
  });

  it('a route’s last start is unknown where the ledger can’t be matched to it, not said to be none', async () => {
    const at = (more) => full('medium', 'claude', { effort: 'medium', ...more });
    const last = (r) => Object.fromEntries(factsOf(r, PRO()))['Last start'];
    expect([last(at()), last(at({ missing: { last_start: 'not_observed' } })), last(at({ missing: { last_start: 'unreadable' } }))]).toEqual(['None recorded', 'Unknown, not observed', 'Unknown, couldn’t be read']);
  });

  it('AC2 an endpoint nothing vouches for is not eligible, and all that is missing is listed', async () => {
    const bare = { ...GATEWAY(), effort: 'low', listings: [] };
    const { drawer } = await openAt('Pro 5 at Low, route details', { detail: () => detailBody({ routes: [bare] }) });
    const [only] = await drawn(drawer);
    expect(verdict(only)).toBe('Not eligible');
    expect(within(only).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['No subscription covers this route', 'Region: not published', 'Context size: not observed', 'No source’s list confirms this path', 'No price is recorded', 'No coding result at Low']);
    expect(facts(only, 'Details of glint/models/pro-5 at Low')).toMatchObject({ Credentials: 'Unverified', 'Provider limits': 'No reading', Provenance: 'No source recorded', '£ per million tokens': 'No price recorded', 'Region / retention': 'Unknown, not published · Retention unconfirmed, so no sensitive payloads' });
    expect(drawer.textContent).toContain('No coding result at Low yet, so Desk can’t rank it.');
  });

  it('AC2 a source rolled back holds its route, and an allowance not read asks for a check first', async () => {
    const at = (more) => full('r', 'claude', { effort: 'medium', ...more });
    const wait = (r) => [eligibility(r).word, rationale(r, PRO(), 'balance')];
    expect(wait(at({ runnable: false, held: ['rolled_back'], catalogue_held: ['rolled_back'], listings: [listing('claude', { held: ['rolled_back'] })] }))).toEqual(['Held', 'Not recommended: its source’s list was put back to an earlier copy that nothing has confirmed since. Check its source before using it.']);
    expect(wait(at({ held: ['pool_unread'], quota: 'stale' }))).toEqual(['Check quota', 'Recommended once checked: Claude plan · Example plan covers it and Glint lists it, and Medium is this model’s best effort on balance. Check first: the last reading of its plan’s allowance has expired.']);
    expect(rationale(at({ held: ['pool_unread', 'subscription_off'], quota: 'unread' }), PRO(), 'balance')).toMatch(/ Check first: its plan’s allowance hasn’t been read\.$/);
    expect(wait(at({ runnable: false, held: ['pool_unread', 'model_retired'], quota: 'unread' }))[1]).toBe('Not recommended: its plan’s allowance hasn’t been read; its publisher has retired the model. Match a supported replacement before routing.');
  });

  it('AC2 a route its plan covers but its source holds is put down to the source, not to a second subscription', () => {
    const said = (more) => rationale(full('r', 'claude', { effort: 'medium', runnable: false, ...more }), PRO(), 'balance');
    expect(said({ held: ['expiry_unknown'], catalogue_held: ['expiry_unknown'] })).toBe('Not recommended: one of its records doesn’t say how long it stands. Check its source before using it.');
    expect(said({ held: ['pool_unread', 'subscription_off', 'catalogue_stale'], catalogue_held: ['catalogue_stale'], quota: 'unread' })).toBe('Not recommended: its plan’s allowance hasn’t been read; its source’s list is out of date. Check its source before using it.');
    expect(said({ covered: false, plans: [], quota: null, held: ['expiry_unknown'] })).toBe('Not recommended: one of its records doesn’t say how long it stands. Check the plan in Usage & costs before using it.');
  });

  it('AC2 an effort with no route of its own says so, and never takes another effort’s verdict', async () => {
    const { drawer } = await openAt('Pro 5 at Max, route details', { detail: () => detailBody({ routes: [full('medium', 'claude', { effort: 'medium' })] }) });
    const [only] = await drawn(drawer);
    expect(verdict(only)).toBe('Eligible');
    expect(drawer.querySelector('[data-verdict]').textContent).toBe('No route at Max');
    expect(drawer.textContent).toContain('1 route, none at Max. Opening one starts nothing.');
  });

  it('a saved catalogue that cannot be read keeps the routes shown, and with none held says why', async () => {
    const up = serve(), broken = () => json({ v: 1, rev: null, asOf: null, stale: true, state: 'unreadable', items: [], next: null, total: 0 });
    let answer = up;
    const get = async (url) => (url.startsWith('/api/models/') ? answer(url) : up(url)), at = (rev) => <Models path="/models" go={() => {}} get={get} snapshot={snap(rev)} />;
    const { rerender } = render(at(1));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.click(opener());
    const dialog = screen.getByRole('dialog');
    await drawn(dialog);
    answer = broken;
    rerender(at(2));
    await waitFor(() => expect(within(dialog).getByRole('status').textContent).toMatch(/^Refresh failed, because the saved catalogue doesn’t match its own record\. /));
    expect(dialog.querySelectorAll('[data-route]')).toHaveLength(3);
    cleanup();
    client.clear();
    render(at(2));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.click(opener());
    expect((await within(screen.getByRole('dialog')).findByRole('alert')).textContent).toBe('Desk can’t read its model catalogue. Try again');
  });

  it('AC3 it closes three ways, each giving the focus back to its row, which stays marked', async () => {
    const { drawer } = await openAt();
    await drawn(drawer);
    expect(document.activeElement).toBe(within(drawer).getByRole('button', { name: 'Close' }));
    const marked = () => [...document.querySelectorAll('tr[aria-current="true"]')].map((r) => r.dataset.row ?? r.dataset.effort);
    const closing = [(d) => fireEvent.click(within(d).getByRole('button', { name: 'Close' })), (d) => fireEvent.keyDown(d, { key: 'Escape' }), (d) => fireEvent.mouseDown(d.parentElement)];
    for (const close of closing) {
      if (!screen.queryByRole('dialog')) fireEvent.click(opener());
      close(screen.getByRole('dialog'));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(opener());
      expect(marked()).toEqual(['Pro 5']);
    }
    opener('Pro 5 at Max, route details').focus();
    fireEvent.click(opener('Pro 5 at Max, route details'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(document.activeElement).toBe(opener('Pro 5 at Max, route details'));
    expect(marked()).toEqual(['max']);
  });

  it('Tab stays inside it, and its links open the subscriptions and the sources', async () => {
    const { drawer, go } = await openAt();
    await drawn(drawer);
    const last = within(drawer).getByRole('link', { name: 'See the sources' });
    fireEvent.keyDown(drawer, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(drawer, { key: 'Tab' });
    expect(document.activeElement).toBe(within(drawer).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(drawer).getByRole('link', { name: 'View subscriptions' }));
    expect(go).toHaveBeenLastCalledWith('/usage/subscriptions');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(opener());
    fireEvent.click(screen.getByRole('link', { name: 'See the sources' }));
    expect(go).toHaveBeenLastCalledWith('/models/sources');
  });

  it('while it loads, with no route, refused or offline it says so', async () => {
    const { drawer } = await openAt(undefined, { detail: () => detailBody({ routes: [], pools: [] }) });
    expect(within(drawer).getByRole('status').textContent).toBe('Loading its routes…');
    await waitFor(() => expect(drawer.querySelector('[data-no-route]').textContent).toBe('Desk has no route to this model, so it can’t be run.'));
    cleanup();
    client.clear();
    const up = serve();
    let answer = () => json({ error: { code: 'not_found', message: 'No such record.' } }, 404);
    const get = async (url) => (url.startsWith('/api/models/') ? answer(url) : up(url)), at = (rev) => <Models path="/models" go={() => {}} get={get} snapshot={snap(rev)} />;
    const { rerender } = render(at(1));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.click(opener());
    const dialog = screen.getByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toBe('No such record. Try again');
    answer = up;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await drawn(dialog);
    answer = () => { throw new TypeError('fetch failed'); };
    rerender(at(2));
    await waitFor(() => expect(within(dialog).getByRole('status').textContent).toMatch(/^Offline\. Showing the last good copy, read .* UTC\. Reconnect to check availability\. Try again$/));
    expect(dialog.querySelectorAll('[data-route]')).toHaveLength(3);
  });
});

describe('Models in the frame', () => {
  it('is in the sidebar after Usage & costs, opens with ⌘9, and reads again when another revision is in force', async () => {
    window.innerWidth = 1440;
    const s = stubServer({ at: new Date().toISOString(), rev: 1, repos: [], no_batch: [], tickets: {}, models: { v: 1, rev: 1, scope: 'acme' } });
    const models = serve(), rest = s.get;
    const get = vi.fn((url, o) => (url.startsWith('/api/models') ? models(url) : rest(url, o)));
    render(<App deps={{ get, Events: s.Events }} />);
    const nav = await screen.findByRole('navigation', { name: 'Desk' });
    const titles = within(nav).getAllByRole('button').map((b) => b.title).filter((x) => /⌘/.test(x));
    expect(titles.slice(4, 7)).toEqual(['Usage & costs ⌘5', 'Models ⌘9', 'Levers ⌘6']);
    await screen.findByText(/^As of /);
    act(() => { fireEvent.keyDown(window, { key: '9', metaKey: true }); });
    expect(await screen.findByRole('heading', { name: 'Pro 5 at Medium' })).toBeTruthy();
    const before = models.mock.calls.length;
    s.send('models.changed', { v: 1, rev: 2, scope: 'acme' });
    await waitFor(() => expect(models.mock.calls.length).toBeGreaterThan(before));
    fireEvent.click(screen.getByRole('link', { name: '8 local agents' }));
    expect(await screen.findByText('Nano is the only model that passes')).toBeTruthy();
    expect(screen.getByRole('link', { name: '8 local agents' }).getAttribute('aria-current')).toBe('page');
  });

  it('DS-1890 a snapshot the server refuses, with none held, is said with a retry, and no catalogue is read until one is given', async () => {
    window.innerWidth = 1440;
    const s = stubServer({ at: new Date().toISOString(), rev: 1, repos: [], no_batch: [], tickets: {}, models: { v: 1, rev: 1, scope: 'acme' } });
    const models = serve(), rest = s.get;
    let refused = true;
    const get = vi.fn((url, o) => (url.startsWith('/api/models') || url.startsWith('/api/sources') ? models(url) : url === '/api/snapshot' && refused ? Promise.resolve(json({ error: 'broken' }, 500)) : rest(url, o)));
    render(<App deps={{ get, Events: s.Events }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    act(() => { fireEvent.keyDown(window, { key: '9', metaKey: true }); });
    const main = await screen.findByRole('main', { name: 'Models' });
    expect((await within(main).findByRole('alert')).textContent).toContain('didn’t say whose models to show');
    expect(within(main).queryByText('Loading model scores…')).toBeNull();
    expect(models).not.toHaveBeenCalled();
    refused = false;
    fireEvent.click(within(main).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Pro 5 at Medium' })).toBeTruthy();
    expect(models.mock.calls.every(([url]) => url.includes('owner=acme'))).toBe(true);
  });
});
