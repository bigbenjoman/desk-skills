import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Decisions } from './decisions.jsx';
import { Health } from './health.jsx';
import { client } from './resources.js';
import { stubServer } from './test-server.js';

const at = (h, m) => new Date(2026, 10, 28, h, m).toISOString();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const SINCE = at(8, 0);
const call = (n, ticket, h, m, more = {}) => ({ id: `d${n}`, at: at(h, m), repo: 'desk-skills', ticket, question: `Question ${n}: keep it or change it?`,
  options: [`keep ${n}`, `change ${n}`], chose: `keep ${n}`, was: null, by: null, category: 'engineering', pr: null, source: 'worker', ...more });

// 12 calls over four tickets, the server's newest first.
const TWELVE = [
  call(1, 'DS-679', 9, 43, { question: "The browser half of test_stitch.mjs is skipped on CI's runner with no expiry (review P1): install desk's Playwright in CI in this PR, or give the skip an expiry and a follow-up ticket?",
    options: ["create follow-up DS-681 (CI installs desk's Playwright, skip fails in CI) and name it on the skip", "change .github/workflows/tests.yml in this PR to install desk's Playwright"],
    chose: "create follow-up DS-681 (CI installs desk's Playwright, skip fails in CI) and name it on the skip" }),
  call(2, 'DS-563', 9, 12), call(3, 'DS-679', 9, 5), call(4, 'DS-585', 8, 31, { options: ['a', 'b', 'c'], chose: 'a' }),
  call(5, 'DS-563', 8, 30), call(6, 'DS-600', 8, 29), call(7, 'DS-600', 8, 28), call(8, 'DS-563', 8, 20),
  call(9, 'DS-679', 8, 15), call(10, 'DS-600', 8, 10), call(11, 'DS-585', 8, 5), call(12, 'DS-600', 8, 1),
];

function open(body) {
  const get = vi.fn(async (url) => (url === '/api/decisions' ? json(body) : json({ error: { message: 'No such route.' } }, 404)));
  render(<Decisions snapshot={{ at: at(10, 8) }} get={get} />);
  return get;
}

afterEach(cleanup);

describe('Decisions', () => {
  it('the count keeps its place in the header, before the read stamp and held while unread', async () => {
    open({ since: SINCE, checkin: true, items: TWELVE });
    const held = screen.getByRole('heading', { level: 1 }).nextElementSibling;
    expect(held.textContent).toBe('');
    expect(await screen.findByText('12 since the 08:00 check-in')).toBe(held);
    expect(held.nextElementSibling.className).toMatch(/^desk-resource-stamp /);
  });

  it('AC5 12 since the 08:00 check-in, grouped by ticket, newest first, each with its question, choice and other options', async () => {
    open({ since: SINCE, checkin: true, items: TWELVE });
    await screen.findByText('12 since the 08:00 check-in');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Decisions');
    const groups = [...document.querySelectorAll('[data-group]')];
    expect(groups.map((g) => g.getAttribute('data-group'))).toEqual(['DS-679', 'DS-563', 'DS-585', 'DS-600']);
    expect([...groups[0].querySelectorAll('[data-decision]')].map((d) => d.getAttribute('data-decision'))).toEqual(['d1', 'd3', 'd9']);
    const first = groups[0].querySelector('[data-decision]');
    expect([...first.children].slice(0, 2).map((c) => c.textContent)).toEqual(['DS-67909:43', 'desk-skills']);
    expect(first.querySelector('[data-question]').textContent).toBe(TWELVE[0].question);
    expect(first.querySelector('[data-chose]').textContent).toBe(`Chose ${TWELVE[0].chose}`);
    expect(first.querySelector('[data-others]').textContent).toBe(`Other option: ${TWELVE[0].options[1]}`);
    const many = document.querySelector('[data-decision="d4"] [data-others]').textContent;
    expect(many).toBe('Other options: b; c');
    expect(document.querySelectorAll('[data-decision]').length).toBe(12);
  });

  it('AC6 with none since the 08:00 check-in it says so', async () => {
    open({ since: SINCE, checkin: true, items: [] });
    await screen.findByText('No decisions taken since the 08:00 check-in.');
    expect(document.querySelector('[data-sub]').textContent).toBe('0 since the 08:00 check-in');
  });

  it('DS-1851 a call overridden since the last read draws the cards under it afresh, and an unchanged answer leaves them', async () => {
    const [one, two] = [call(1, 'DS-1', 9, 5), call(2, 'DS-2', 9, 0)];
    const answers = [[one, two], [one, two], [{ ...one, chose: 'change 1', was: 'keep 1', by: 'ben' }, two]];
    const get = vi.fn(async () => json({ since: SINCE, checkin: true, items: answers.shift() }));
    const page = (rev) => <Decisions snapshot={{ at: at(10, 8), decisions: { rev } }} get={get} />;
    const under = () => document.querySelector('[data-decision="d2"]');
    const { rerender } = render(page('a'));
    await screen.findByText(/2 since/);
    const was = under();
    rerender(page('b'));
    await vi.waitFor(() => expect(answers.length).toBe(1));
    await new Promise((done) => { setTimeout(done, 0); });
    expect(under()).toBe(was);
    rerender(page('c'));
    await screen.findByText(/overridden by ben/);
    expect(was.isConnected).toBe(false);
  });

  it('an overridden call shows the person\'s choice and what desk chose', async () => {
    open({ since: SINCE, checkin: true, items: [call(1, 'DS-1', 9, 0, { chose: 'change 1', was: 'keep 1', by: 'ben' })] });
    await screen.findByText(/1 since/);
    expect(document.querySelector('[data-chose]').textContent).toBe('Chose change 1 (overridden by ben; desk chose keep 1)');
    expect(document.querySelector('[data-others]').textContent).toBe('Other option: keep 1');
  });

  const SLUG = 'bigbenjoman__desk-skills';
  const REPOS = [{ id: SLUG, slug: SLUG, name: 'desk-skills' }, { id: 'acme__web', slug: 'acme__web', name: 'web' }];
  const ROUTES = { ticket: () => null, workers: () => null };
  const TWO = { since: SINCE, checkin: true, items: [call(1, 'DS-1', 9, 5), call(2, 'DS-2', 9, 0), call(3, 'SV-1', 8, 30, { repo: 'web' })] };
  const BROWSER = { id: 'browser', name: 'browser', state: 'failed', why: "Playwright can't start Chrome", runs: 3, since: at(9, 58), holds: 'holds every spawn in desk-skills', fix: null, run: null, repos: ['desk-skills'] };
  const shown = () => [...document.querySelectorAll('[data-decision]')].map((d) => d.dataset.decision);

  it('DS-1881: each call shows where its ticket is now and opens its worker or its ticket; a ticket the snapshot lacks is Unknown', async () => {
    const go = vi.fn();
    const snapshot = { at: at(10, 8), repos: REPOS, tickets: { [SLUG]: [{ key: 'DS-1', state: 'running', group: 'running', stage: '4/9 verify' }, { key: 'DS-2', state: 'needs', group: 'needs', stage: null }] } };
    render(<Decisions snapshot={snapshot} go={go} routes={{ ...ROUTES, repos: () => null }} get={async () => json(TWO)} />);
    await screen.findByText(/3 since/);
    fireEvent.click(within(document.querySelector('[data-decision="d3"]')).getByRole('button', { name: 'web' }));
    expect(go).toHaveBeenCalledWith('/repos/acme__web');
    go.mockClear();
    const now = (id) => ['data-stage', 'data-disposition'].map((a) => document.querySelector(`[data-decision="${id}"] [${a}]`).textContent);
    expect([now('d1'), now('d2'), now('d3')]).toEqual([['4/9 Verify', 'Running'], ['Not reported', 'Needs you'], ['Unknown', 'Unknown']]);
    fireEvent.click(screen.getByRole('button', { name: 'Worker on DS-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ticket DS-2' }));
    expect(go.mock.calls).toEqual([['/workers/desk-skills/DS-1'], ['/t/desk-skills/DS-2']]);
  });

  it('DS-1881: a ticket put off, or waiting behind another, reads as the Queue has it, not as Needs you', async () => {
    const page = (...rows) => <Decisions snapshot={{ at: at(10, 8), repos: REPOS, tickets: { [SLUG]: rows.map(([state, group], i) => ({ key: `DS-${i + 1}`, state, group })) } }} go={vi.fn()} get={async () => json(TWO)} />;
    const said = () => [...document.querySelectorAll('[data-disposition]')].map((t) => t.textContent);
    const { rerender } = render(page(['needs', 'putoff'], ['stuck', 'waiting']));
    await screen.findByText(/3 since/);
    expect(said()).toEqual(['Put off', 'Waiting', 'Unknown']);
    // Two states the server lists under Waiting that the Queue still names by their own word.
    rerender(page(['finishing', 'waiting'], ['queued', 'waiting']));
    expect(said()).toEqual(['Running', 'Ready', 'Unknown']);
  });

  it('DS-1861: a ticket whose step is someone else\'s reads as waiting on them, not as Needs you', async () => {
    const tickets = { [SLUG]: [{ key: 'DS-1', state: 'needs', group: 'fyi', owner: 'Chris Anthony' }, { key: 'DS-2', state: 'needs', group: 'needs', owner: null }] };
    render(<Decisions snapshot={{ at: at(10, 8), repos: REPOS, tickets }} go={vi.fn()} get={async () => json(TWO)} />);
    await screen.findByText(/3 since/);
    expect([...document.querySelectorAll('[data-disposition]')].map((x) => x.textContent)).toEqual(['Waiting on Chris Anthony', 'Needs you', 'Unknown']);
  });

  it('DS-1881 AC3: a call arriving keeps focus on the control it was on, and the table where it was scrolled', async () => {
    const answers = [TWO, { ...TWO, items: [call(9, 'DS-9', 9, 40), ...TWO.items] }];
    const get = async () => json(answers.shift());
    const page = (rev) => <Decisions snapshot={{ at: at(10, 8), repos: REPOS, decisions: { rev } }} go={vi.fn()} routes={ROUTES} get={get} />;
    const { rerender } = render(page('a'));
    const was = await screen.findByRole('button', { name: 'Ticket DS-2' });
    was.focus();
    document.querySelector('[data-sideways]').scrollLeft = 40;
    rerender(page('b'));
    await screen.findByText(/4 since/);
    expect(was.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ticket DS-2' }));
    expect(document.querySelector('[data-sideways]').scrollLeft).toBe(40);
  });

  it('DS-1881: a repo\'s tab shows its calls alone, and says so when it has none', async () => {
    const go = vi.fn();
    const view = (path) => <Decisions path={path} snapshot={{ at: at(10, 8), repos: [...REPOS, { id: 'x', slug: 'x', name: 'idle' }] }} go={go} get={async () => json(TWO)} />;
    const { rerender } = render(view('/decisions'));
    await screen.findByText(/3 since/);
    fireEvent.click(screen.getByRole('button', { name: 'web' }));
    expect(go).toHaveBeenCalledWith('/decisions/web');
    rerender(view('/decisions/web'));
    expect([shown(), screen.getByRole('button', { name: 'web' }).getAttribute('aria-current')]).toEqual([['d3'], 'page']);
    rerender(view('/decisions/idle'));
    expect(document.querySelector('[data-empty]').textContent).toBe('No decisions taken in idle since the 08:00 check-in.');
  });

  it('DS-1974 AC1-2: the closing line waits for the calls, is drawn afresh when they change, and stands under a failed read', async () => {
    const closing = () => document.querySelector('[data-closing]');
    let answer;
    const get = vi.fn(() => new Promise((ok) => { answer = ok; }));
    const page = (rev) => <Decisions snapshot={{ at: at(10, 8), repos: REPOS, decisions: { rev } }} go={vi.fn()} routes={{ models: () => null }} get={get} />;
    client.clear();
    const { rerender } = render(page('a'));
    expect(closing()).toBeNull();
    await act(async () => { answer(json(TWO)); });
    const was = closing();
    expect(was.textContent).toMatch(/^These are the calls Desk took for you\./);
    rerender(page('b'));
    await act(async () => { answer(json({ ...TWO, items: TWO.items.slice(1) })); });
    expect([was.isConnected, !!closing()]).toEqual([false, true]);
    cleanup();
    client.clear();
    render(page('a'));
    await act(async () => { answer(json({ error: { message: 'No.' } }, 500)); });
    expect(closing()).toBeTruthy();
  });

  it('DS-1974 AC1: the repo tabs wait for the snapshot, then keep their order when a newer one ranks the repos another way', async () => {
    const tabs = () => within(screen.getByRole('navigation', { name: 'Decisions by repository' })).getAllByRole('button').map((b) => b.textContent);
    const page = (repos) => <Decisions snapshot={repos && { at: at(10, 8), repos }} go={vi.fn()} get={async () => json(TWO)} />;
    const { rerender } = render(page(null));
    await screen.findByText(/3 since/);
    expect(tabs()).toEqual(['All decisions']);
    rerender(page(REPOS));
    expect(tabs()).toEqual(['All decisions', 'desk-skills', 'web']);
    rerender(page([{ id: 'new', slug: 'new', name: 'new' }, ...[...REPOS].reverse()]));
    expect(tabs()).toEqual(['All decisions', 'desk-skills', 'web', 'new']);
  });

  it('DS-1974 AC1-2: what is under a health check\'s evidence is drawn afresh when its words change, with focus kept, and stays put when only a digit does', async () => {
    client.clear();
    let row = BROWSER, health;
    const get = vi.fn(async (url) => (url === '/api/health' ? new Promise((ok) => { health = () => ok(json({ at: at(10, 7), rows: [row] })); }) : json(TWO)));
    const view = (rev) => <Decisions path="/decisions/desk-skills/browser" snapshot={{ at: at(10, 8), repos: REPOS, health: { rev } }} go={vi.fn()} get={get} />;
    const { rerender } = render(view('a'));
    await screen.findByText(/3 since/);
    const search = () => screen.getByRole('searchbox', { name: 'Search decisions' });
    const read = async (rev) => { rerender(view(rev)); await act(async () => { health(); }); };
    const first = search();
    first.focus();
    await act(async () => { health(); });
    const second = search();
    expect([first.isConnected, document.activeElement]).toEqual([false, second]);
    row = { ...BROWSER, runs: 4 };
    await read('b');
    expect([screen.getByText(/failing 4 passes/) != null, search()]).toEqual([true, second]);
    row = { ...BROWSER, why: 'Chrome is not installed' };
    await read('c');
    expect(second.isConnected).toBe(false);
  });

  it('DS-1974 AC1: a new count of results is drawn afresh in the room held for it', async () => {
    client.clear();
    const answers = [TWO, { ...TWO, items: TWO.items.slice(1) }];
    const page = (rev) => <Decisions snapshot={{ at: at(10, 8), repos: REPOS, decisions: { rev } }} go={vi.fn()} get={async () => json(answers.shift())} />;
    const { rerender } = render(page('a'));
    const room = document.querySelector('[data-results]');
    expect([room.textContent, room.className.includes('min-w-[12ch]')]).toEqual(['', true]);
    const was = await screen.findByText('3 results');
    rerender(page('b'));
    await screen.findByText('2 results');
    expect([was.isConnected, document.querySelector('[data-results]')]).toEqual([false, room]);
  });

  it('DS-1881 AC2: opened from a health check, its repo stays selected and its evidence stays on show as both reads move on', async () => {
    let check = BROWSER;
    const get = vi.fn(async (url) => json(url === '/api/health' ? { at: at(10, 7), rows: [check] } : TWO));
    const view = (rev) => <Decisions path="/decisions/desk-skills/browser" snapshot={{ at: at(10, 8), repos: REPOS, health: { rev }, decisions: { rev } }} go={vi.fn()} get={get} />;
    const { rerender } = render(view('a'));
    await screen.findByText(/3 since/);
    const incident = () => screen.getByRole('region', { name: 'Health check browser' });
    await within(incident()).findByText("Playwright can't start Chrome");
    const kept = () => [shown(), screen.getByRole('button', { name: 'desk-skills' }).getAttribute('aria-current')];
    expect(kept()).toEqual([['d1', 'd2'], 'page']);
    expect(incident().querySelector('[data-line]').textContent).toBe("Playwright can't start Chrome · failing 3 passes · holds every spawn in desk-skills");
    check = { ...BROWSER, runs: 4 };
    rerender(view('b'));
    await within(incident()).findByText(/failing 4 passes/);
    expect(kept()).toEqual([['d1', 'd2'], 'page']);
    check = { id: 'browser', name: 'browser', state: 'ok', text: 'desk-skills' };
    rerender(view('c'));
    await within(incident()).findByText('browser passes now');
    expect(kept()).toEqual([['d1', 'd2'], 'page']);
  });

  it('DS-1881 AC2: a health read the server refuses says so in the incident\'s place, and the repo\'s calls stay', async () => {
    client.clear();
    const get = async (url) => (url === '/api/health' ? json({ error: { message: "Could not read desk's state; see the server log." } }, 500) : json(TWO));
    render(<Decisions path="/decisions/desk-skills/browser" snapshot={{ at: at(10, 8), repos: REPOS }} go={vi.fn()} get={get} />);
    const incident = await screen.findByRole('region', { name: 'Health check browser' });
    expect((await within(incident).findByRole('alert')).textContent).toBe("Could not read desk's state; see the server log. Try again");
    await waitFor(() => expect(shown()).toEqual(['d1', 'd2']));
  });

  it('DS-1881 AC2: from Health, Review desk-skills decisions opens them with the check, and back returns to the button', async () => {
    client.clear();
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const s = stubServer({ at: at(10, 8), rev: 1, machine: { running: 0 }, needs_you: { count: 0 }, repos: REPOS.map((r) => ({ ...r, batches: [], production_broken: [] })), no_batch: [], tickets: {} });
    const base = s.get;
    const get = async (url, o) => (url === '/api/health' ? json({ at: at(10, 7), rows: [BROWSER] }) : url === '/api/decisions' ? json(TWO) : base(url, o));
    render(<App deps={{ get, Events: s.Events, store: undefined, routes: { health: Health, decisions: Decisions } }} />);
    await screen.findByText(/^As of /);
    act(() => { fireEvent.keyDown(window, { key: '7', metaKey: true }); });
    const review = await screen.findByRole('button', { name: 'Review desk-skills decisions' });
    review.focus();
    fireEvent.click(review);
    await screen.findByRole('region', { name: 'Health check browser' });
    await waitFor(() => expect(shown()).toEqual(['d1', 'd2']));
    act(() => { fireEvent.keyDown(window, { key: '[', metaKey: true }); });
    await waitFor(() => expect(document.activeElement.textContent).toBe('Review desk-skills decisions'));
  });
});
