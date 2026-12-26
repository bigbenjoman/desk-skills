// Every owner, repo, model and figure here is made up. The shapes are GET /api/performance's (desk-ui-models.mjs),
// which tests/test_desk_ui_models.mjs checks on the server's side.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Models } from './models.jsx';
import { all, body, cohort, OPTIONS, RESULT, route, SMALL, spend } from './performance.fixture.js';
import { client, readPages, saves } from './resources.js';
import { json } from './test-server.js';

// A server that answers `answer(filters)`, echoing the filters asked for as the real one does.
const serve = (answer = () => ({})) => vi.fn(async (url) => {
  const asked = Object.fromEntries(new URL(url, 'http://desk').searchParams);
  const got = answer(asked);
  return got instanceof Response ? got : json(body({ filters: { ...body().filters, ...asked }, ...got }));
});
async function show(answer) {
  const get = serve(answer), go = vi.fn();
  render(<Models path="/models/performance" go={go} get={get} snapshot={{ models: { v: 1, rev: 1, scope: 'acme' } }} />);
  await waitFor(() => expect(screen.queryByText('Loading your results…')).toBeNull());
  return { get, go };
}
const cards = () => [...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dd').textContent, d.querySelector('dt').textContent]);
const rowsIn = (name) => [...within(screen.getByRole('region', { name })).getAllByRole('row')].slice(1).map((r) => [...r.children].map((c) => c.textContent));
const pick = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => { window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })); });
afterEach(() => { cleanup(); client.clear(); sessionStorage.clear(); });

describe('My performance', () => {
  it('the approved board: accepted over attempts, the interval, the cost and the rate, then how each attempt ended', async () => {
    const { get } = await show();
    expect(cards()).toEqual([['20 / 25', 'Unique acceptances / attempts'], ['80%', '95% Wilson interval · 61–91%'], ['£0.50', 'Allocated per acceptance'], ['2.0 / h', '10 elapsed hours']]);
    expect(rowsIn('How the attempts ended')).toEqual([['Passed on exact head', '20', '6 h', '£8.00'], ['Check failure · reworked', '3', '1 h', '£1.20'], ['Stopped at a usage limit', '2', '24 min', '£0.80']]);
    expect(document.querySelector('[data-about]').textContent).toBe('December 2026 · all repos · Pro 5 High · Anthropic via Claude Code');
    expect(document.querySelector('[data-notes]').textContent).toContain('20 tickets accepted · 5 after a retry.');
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/performance?owner=acme']);
  });

  it('is a tab of Models, and says published scores are the Catalogue’s, not counted here', async () => {
    const { go } = await show();
    const tabs = within(screen.getByRole('navigation', { name: 'Models pages' }));
    expect(tabs.getByRole('link', { current: 'page' }).textContent).toBe('My performance');
    expect(screen.queryByRole('navigation', { name: 'Catalogue view' })).toBeNull();
    expect(document.querySelector('[data-notes]').textContent).toContain('Published scores use other harnesses and another cost basis, so none is counted here.');
    fireEvent.click(tabs.getByRole('link', { name: 'Catalogue' }));
    fireEvent.click(screen.getByRole('link', { name: 'See them in the Catalogue →' }));
    expect(go.mock.calls).toEqual([['/models'], ['/models']]);
  });

  it('Refresh reads your results again and none of the catalogue, and what it came to is said here alone', async () => {
    const get = serve(), at = (path) => <Models path={path} go={vi.fn()} get={get} snapshot={{ models: { v: 1, rev: 1, scope: 'acme' } }} />;
    const { rerender } = render(at('/models/performance'));
    await waitFor(() => expect(cards()).toHaveLength(4));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const said = () => document.querySelector('[data-feed]').textContent;
    await waitFor(() => expect(said()).toMatch(/^Refresh complete\. Your results were read on .* UTC\.$/));
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/performance?owner=acme', '/api/performance?owner=acme']);
    expect(document.querySelector('[data-scores-read]')).toBeNull();
    get.mockImplementation(() => new Promise(() => {}));
    rerender(at('/models'));
    expect(said()).toBe('');
  });

  it('AC2 a filter that leaves too few shows the sample and why, in place of every figure and rank', async () => {
    const { get } = await show((asked) => (asked.effort ? SMALL : {}));
    pick('Effort', 'medium');
    // Nothing of the cohort before is left under the new filter while the server is asked.
    expect(cards()).toEqual([]);
    const note = await screen.findByText(/Not enough evidence/);
    expect(note.textContent).toContain('Not enough evidence · 3 attempts. At least 20 attempts are required.');
    expect(cards()).toEqual([]);
    expect(screen.queryByRole('table')).toBeNull();
    expect(get.mock.calls.at(-1)[0]).toBe('/api/performance?owner=acme&effort=medium');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(cards()).toHaveLength(4));
    expect(screen.getByLabelText('Effort').value).toBe('');
  });

  it('by route, one with too few attempts says how many it has and gets no figure', async () => {
    const other = route('Swift 2', 4, null, { harness: 'codex', provider: 'openai', effort: null });
    await show(() => ({ items: [route('Pro 5', 25, RESULT()), other] }));
    expect(rowsIn('Accepted work by route')).toEqual([['Pro 5 HighAnthropic via Claude Code', '20 / 25', '80%61–91%', '£0.50', '2.0'], ['Swift 2OpenAI via Codex', 'Not enough evidence · 4 of 20 attempts']]);
  });

  it('with the plan’s share unknown it shows API prices, named as that, with the reason', async () => {
    const result = RESULT({ spend: { api: all(10e6, 2), plan: null }, plan_why: ['month_not_over', 'run_use_unread'] });
    await show(() => ({ cohort: cohort(result, { open: 2, unverified: 1 }) }));
    expect(cards()[2]).toEqual(['£0.50 or more', 'Per acceptance at API prices']);
    expect(screen.getByRole('columnheader', { name: 'Spend at API prices' })).toBeTruthy();
    const notes = document.querySelector('[data-notes]').textContent;
    expect(notes).toContain('the plan’s share isn’t known because the month isn’t over and some runs’ plan use wasn’t read.');
    expect(notes).toContain('Not counted: 2 still open and 1 without full evidence. One without full evidence that led to an acceptance still adds its spend and time.');
  });

  it('every filter has a name, in reading order, and offers what the server gave', async () => {
    await show();
    expect(screen.getAllByRole('combobox').map((s) => s.getAttribute('aria-label'))).toEqual(['Month', 'Activity', 'Host', 'Repo', 'Complexity', 'Harness', 'Effort']);
    expect([...screen.getByLabelText('Repo').options].map((o) => o.textContent)).toEqual(['All repos', 'shop', 'web']);
    expect([...screen.getByLabelText('Host').options].map((o) => o.textContent)).toEqual(['All hosts', 'This Mac', 'Cloud']);
  });

  it('AC3 a refused repo shows the refusal and none of the figures before it, and clears', async () => {
    await show((asked) => (asked.repo ? json({ error: { code: 'not_found', message: 'No such record.' } }, 404) : {}));
    pick('Repo', 'acme__web');
    expect(await screen.findByText(/No such record/)).toBeTruthy();
    expect(cards()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(cards()).toHaveLength(4));
  });

  it.each([
    ['absent', 'Desk doesn’t know which repos are yours'], ['reversed', 'Your results are on hold'], ['owner_unset', 'Desk doesn’t know whose results to show'], ['unreadable', 'Desk can’t read which repos are yours'],
  ])('with its records %s it says so and shows no figure', async (state, title) => {
    await show(() => ({ state, items: [], cohort: cohort(null, { attempts: 0 }), options: { ...OPTIONS, month: [], repo: [] }, asOf: null }));
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    expect(cards()).toEqual([]);
  });

  it('AC3 another owner’s answer is never drawn: not while theirs is read, not before the window knows whose it is, and none is saved', async () => {
    let answer;
    const get = vi.fn((url) => (url.includes('owner=other') ? new Promise((ok) => { answer = ok; }) : serve()(url)));
    const at = (scope) => <Models path="/models/performance" go={vi.fn()} get={get} snapshot={scope === undefined ? null : { models: { v: 1, rev: 1, scope } }} />;
    const { rerender } = render(at(undefined));
    expect(screen.getByText('Loading your results…')).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
    rerender(at('acme'));
    await waitFor(() => expect(cards()).toHaveLength(4));
    rerender(at('other'));
    await waitFor(() => expect(answer).toBeTruthy());
    expect(screen.getByText('Loading your results…')).toBeTruthy();
    expect([cards(), screen.queryByLabelText('Repo'), document.querySelector('[data-last-ended]')]).toEqual([[], null, null]);
    expect(saves('/api/performance?owner=acme')).toBe(false);
  });

  it('a second page is asked for at the same read, with or without a filter', async () => {
    const pages = vi.fn(async (url) => json({ items: [url.includes('cursor') ? 2 : 1], next: url.includes('cursor') ? null : 'c' }));
    for (const url of ['/api/performance', '/api/performance?effort=high']) expect((await readPages(pages, url)).body.items).toEqual([1, 2]);
    expect(pages.mock.calls.map(([url]) => url).filter((u) => u.includes('cursor'))).toEqual(['/api/performance?cursor=c', '/api/performance?effort=high&cursor=c']);
  });
});
