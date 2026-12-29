import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMap } from '../../bin/unblock-page.mjs';
import { ReposRoute } from './repos.jsx';
import { client, forgetPlaces } from './resources.js';
import { mapAt, mapPath, ROUTES, screenAt } from './routes.js';
import { json } from './test-server.js';
import { AT, LINKS, LOST, mapBody, PROD, QUEUE, SLUG, SNAPSHOT, VIEW } from './unblock.fixture.js';
import { groupsOf } from './unblock.jsx';

const NONE = { ...VIEW, counts: { waiting: 0, needs: 0, putoff: 0, running: 3 }, roots: [], path: [], items: [] };
const REFRESH = `/api/unblock/${SLUG}/refresh`;
async function open(path, { map = mapBody(), queue = QUEUE, routes = ROUTES } = {}) {
  // `press` answers a Refresh now: the server's 202 is the map as it now reads.
  const s = { map, press: async () => json(s.map = { ...s.map, updating: true, refreshing: true }, 202) };
  const get = vi.fn(async (url) => (url === REFRESH ? s.press() : url === `/api/unblock/${SLUG}` ? (s.map.status ? json(s.map.body, s.map.status) : json(s.map)) : url === `/api/repos/${encodeURIComponent(queue.id)}` ? json(queue) : json({ error: { code: 'not_found', message: 'No such route.' } }, 404)));
  const go = vi.fn();
  render(<ReposRoute path={path} go={go} snapshot={SNAPSHOT} get={get} routes={routes} />);
  await act(async () => {});
  return { get, go, s };
}
const words = (el) => el.textContent.replace(/[↗→]/g, '').replace(/\s+/g, ' ').trim();
const rowsOf = (label) => [...screen.getByRole('table', { name: label }).querySelectorAll('tbody tr')];
const press = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const group = (title) => document.querySelector(`[data-root-group="${title}"]`);

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); window.desk = { openExternal: vi.fn() }; });
afterEach(() => { cleanup(); client.clear(); forgetPlaces(); delete window.desk; });

describe('the unblock map', () => {
  it('AC4 shows the roots, the counts and the tickets of the page desk-q opens, over the same view', async () => {
    await open(mapPath(SLUG));
    const page = new DOMParser().parseFromString(renderMap(VIEW, { at: AT, name: 'shop', links: LINKS }), 'text/html');
    const pageRows = (cls) => [...page.querySelectorAll(`.${cls} tbody tr`)].map((tr) => [...tr.cells].map((c) => words(c).replace(/ /g, '')));
    const appRows = (label) => rowsOf(label).map((tr) => [...tr.cells].map((c) => words(c).replace(/ /g, '')));
    expect(pageRows('roots')).toHaveLength(5);
    expect(appRows('What holds the queue')).toEqual(pageRows('roots'));
    expect(appRows('Every held ticket')).toEqual(pageRows('items'));
    expect(appRows('Cleared today')).toEqual(pageRows('cleared'));
    expect([...document.querySelectorAll('[data-map-counts] [data-figure]')].map((f) => [f.querySelector('dt').textContent, f.querySelector('dd').textContent]))
      .toEqual([...page.querySelectorAll('.summary > div')].map((d) => [d.querySelector('small').textContent, d.querySelector('strong').textContent]));
    expect(document.querySelector('[data-lead]').textContent).toBe(page.querySelector('.lead').textContent);
    expect(document.querySelector('[data-lead]').textContent).toBe('Five roots hold 52 tickets. Desk is clearing two, and three need you.');
  });

  it('AC6 opens at one root, which is marked, focused and brought into view, and stays put on a later read', async () => {
    const { get } = await open(mapPath(SLUG, PROD[1].id));
    const on = document.querySelector('[aria-current="true"][data-root]');
    expect(on.dataset.root).toBe('One round of production OKs, 4 together');
    expect(document.activeElement).toBe(on);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    await act(async () => { await client.refetchQueries({ queryKey: [`/api/unblock/${SLUG}`] }); });
    expect(get.mock.calls.filter(([u]) => u === `/api/unblock/${SLUG}`).length).toBe(2);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('says so when the root it was opened at is not on the map', async () => {
    await open(mapPath(SLUG, 'gone'));
    expect(screen.getByText('That ask is not on this map')).toBeTruthy();
    expect(document.querySelector('[data-root][aria-current]')).toBeNull();
  });

  it('opens a question in the Inbox, at its group where the root is several, and a pull request on GitHub', async () => {
    const { go } = await open(mapPath(SLUG));
    await press('Answer in Inbox: Sign off the lesson scripts');
    expect(go).toHaveBeenLastCalledWith(`/inbox/${SLUG}/DEMO-301/parked`);
    await press('Answer in Inbox: One round of production OKs, 4 together');
    expect(go).toHaveBeenLastCalledWith(`/inbox/root/${encodeURIComponent(PROD[0].id)}`);
    await press('View checks: Failing checks, #52');
    expect(window.desk.openExternal).toHaveBeenLastCalledWith('https://github.com/acme/shop/pull/52/checks');
    await press(/shop queue/);
    expect(go).toHaveBeenLastCalledWith(`/repos/${SLUG}`);
  });

  it('finds a ticket by its words and its status', async () => {
    await open(mapPath(SLUG));
    const shown = () => document.querySelector('[data-shown]').textContent;
    expect(shown()).toBe('60 of 60 shown');
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'Put off' } });
    expect(shown()).toBe('8 of 60 shown');
    fireEvent.change(screen.getByLabelText('Find a ticket'), { target: { value: 'nothing like it' } });
    expect(shown()).toBe('0 of 60 shown');
    await press('Clear filters');
    expect(shown()).toBe('60 of 60 shown');
  });

  it('says what is wrong with a map: a failed update, tickets with no root, or one nothing has rebuilt', async () => {
    const { go } = await open(mapPath(SLUG), { map: mapBody({ ...VIEW, unexplained: LOST }, { failed: { at: '2026-12-23T14:20:00.000Z', why: 'desk could not read the queue', detail: 'EACCES' } }) });
    expect(screen.getByText('This map is from 14:02 UTC')).toBeTruthy();
    expect(screen.getByText('The 14:20 update failed because desk could not read the queue. It will try again on its next check.')).toBeTruthy();
    await press(/Check health/);
    expect(go).toHaveBeenLastCalledWith('/health');
    expect(screen.getByText('4 held tickets match no root')).toBeTruthy();
    await press(/View the 4 tickets/);
    expect(document.activeElement.id).toBe('map-items');
    cleanup(); client.clear();
    await open(mapPath(SLUG), { map: mapBody(VIEW, { stale: true }) });
    expect(screen.getByText('This map may be out of date')).toBeTruthy();
  });

  it('says nothing is held, that a map is being built, and why one cannot be read', async () => {
    await open(mapPath(SLUG), { map: mapBody(NONE) });
    expect(screen.getByRole('heading', { name: 'Nothing is holding the queue' })).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'What holds the queue' })).toBeNull();
    cleanup(); client.clear();
    await open(mapPath(SLUG), { map: { slug: SLUG, name: null, at: null, stale: false, lost: null, failed: null, updating: true } });
    expect(screen.getByText('Building the unblock map…')).toBeTruthy();
    cleanup(); client.clear();
    await open(mapPath(SLUG), { map: { status: 500, body: { error: { code: 'read', message: 'Could not read the unblock map; see the server log.' } } } });
    expect(screen.getByText(/Could not read the unblock map/)).toBeTruthy();
  });

  it('is a page of the Repos screen, by a path that reads back', () => {
    const path = mapPath(SLUG, PROD[0].id);
    expect(mapAt(path)).toEqual({ slug: SLUG, at: PROD[0].id });
    expect([screenAt(path, ROUTES).id, screenAt(path, ROUTES).title(path)]).toEqual(['repos', 'shop · Unblock map']);
    expect(mapAt(`/repos/${SLUG}`)).toBeNull();
  });
});

// The same button in both places, `at` what is on screen while the last map stays readable.
describe.each([
  ['the Unblock map page', mapPath(SLUG), null, () => rowsOf('What holds the queue').length],
  ['the By root tab', `/repos/${SLUG}`, 'By root', () => document.querySelectorAll('[data-root-group]').length],
])('Refresh now on %s (DS-2091)', (_name, path, tab, drawn) => {
  const start = async (opts) => { const o = await open(path, opts); if (tab) await press(tab); return o; };
  const button = () => screen.getByRole('button', { name: /^Refresh/ }), built = () => words(document.querySelector('[data-built]'));
  const posts = (get) => get.mock.calls.filter(([u]) => u === REFRESH), again = () => act(async () => { await client.refetchQueries({ queryKey: [`/api/unblock/${SLUG}`] }); });

  it('AC1 AC2 AC4 builds a new map in place, readable and pressed once meanwhile', async () => {
    const { get, s } = await start();
    expect([button().textContent, built().includes('14:02 UTC')]).toEqual(['Refresh now', true]);
    button().focus();
    await press('Refresh now');
    expect(posts(get)).toEqual([[REFRESH, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }]]);
    expect([button().textContent, button().getAttribute('aria-disabled'), drawn()]).toEqual(['Refreshing…', 'true', 5]);
    await press('Refreshing…');
    expect(posts(get)).toHaveLength(1);
    s.map = { ...mapBody(), at: '2026-12-23T14:09:00.000Z' };
    await again();
    expect([button().textContent, button().getAttribute('aria-disabled'), built().includes('14:09 UTC'), document.activeElement]).toEqual(['Refresh now', null, true, button()]);
  });

  it("AC5 can be pressed over a build of desk's own, and stays Refreshing… until the newer map is shown", async () => {
    const { s } = await start({ map: mapBody(undefined, { updating: true }) });
    expect(button().textContent).toBe('Refresh now');
    await press('Refresh now');
    s.map = { ...s.map, at: '2026-12-23T14:03:00.000Z' };
    await again();
    expect(button().textContent).toBe('Refreshing…');
  });

  it('AC6 a build that fails leaves the last map and why, and the button ready', async () => {
    const { get, s } = await start();
    await press('Refresh now');
    s.map = mapBody(undefined, { failed: { at: '2026-12-23T14:20:00.000Z', why: 'desk hit an error', detail: 'no room' } });
    await again();
    expect(screen.getByText(/^The 14:20 update failed because desk hit an error/)).toBeTruthy();
    expect([button().textContent, drawn()]).toEqual(['Refresh now', 5]);
    await press('Refresh now');
    expect(posts(get)).toHaveLength(2);
  });

  it('says why a press was not taken, and can be pressed again', async () => {
    const { get, s } = await start();
    s.press = async () => json({ error: { code: 'restarting', message: 'Desk is restarting, so nothing ran.' } }, 503);
    await press('Refresh now');
    expect(screen.getByText("The map wasn't refreshed")).toBeTruthy();
    expect(screen.getByText('Desk is restarting, so nothing ran.')).toBeTruthy();
    s.press = async () => { throw new TypeError('no server'); };
    await press('Refresh now');
    expect(screen.getByText("Desk couldn't reach its server, so nothing ran.")).toBeTruthy();
    expect([button().textContent, drawn(), posts(get).length]).toEqual(['Refresh now', 5, 2]);
  });
});

describe('the Queue by root', () => {
  it('AC1 names the root that holds each held ticket, and who acts on it', async () => {
    await open(`/repos/${SLUG}`);
    // More than 20 waiting start folded.
    await press('Show all 32 waiting');
    const cell = (key) => words(document.querySelector(`tr[data-row="${key}"] [data-held-by]`));
    await waitFor(() => expect(cell('DEMO-143')).toBe('Epic pull request, #40Desk'));
    expect(cell('DEMO-302')).toBe('Sign off the lesson scriptsYou');
    for (const i of VIEW.items) expect(cell(i.key), i.key).not.toBe('–');
    expect([...document.querySelectorAll('[data-counts] [data-figure]')].map((f) => [f.dataset.figure, f.querySelector('dd').textContent])).toEqual([['running', '0'], ['ready', '0'], ['held', '60'], ['merging', '0'], ['done', '14']]);
  });

  it("AC1 names it on the Board's cards too", async () => {
    await open(`/repos/${SLUG}`);
    await press('Board');
    const cell = (key) => words(document.querySelector(`[data-card="${key}"] [data-held-by]`));
    await waitFor(() => expect(cell('DEMO-143')).toBe('Held byEpic pull request, #40Desk'));
    expect(cell('DEMO-302')).toBe('Held bySign off the lesson scriptsYou');
  });

  it('AC1 groups the held tickets by root, the first open, with those put off apart', async () => {
    const { go } = await open(`/repos/${SLUG}`);
    await press('By root');
    const of = (title) => [group(title).querySelector('[data-holds]').textContent, group(title).querySelectorAll('[data-held]').length];
    expect([...document.querySelectorAll('[data-root-group]')].map((g) => [g.dataset.rootGroup, g.querySelector('[data-holds]').textContent]))
      .toEqual([['Epic pull request, #40', '30'], ['Failing checks, #52', '2'], ['Sign off the lesson scripts', '10'], ['Check the app on a phone', '6'], ['One round of production OKs, 4 together', '4']]);
    expect(of('Epic pull request, #40')).toEqual(['30', 10]);
    expect(words(group('Epic pull request, #40').querySelector('[data-held="DEMO-142"]'))).toBe('DEMO-142Choose the email copy at send timeDEMO-141S');
    await press('See all 30');
    expect(go).toHaveBeenLastCalledWith(mapPath(SLUG, 'all'));
    expect(of('Failing checks, #52')).toEqual(['2', 0]);
    await press('Show 2 tickets: Failing checks, #52');
    expect(of('Failing checks, #52')).toEqual(['2', 2]);
    await press('Answer in Inbox: Check the app on a phone');
    expect(go).toHaveBeenLastCalledWith(`/inbox/${SLUG}/DEMO-401/parked`);
    expect(document.querySelector('[data-by-root]').textContent).toContain('8 more tickets are put off, so they hold nothing.');
    await press('View them');
    expect([...document.querySelectorAll('[data-row]')].map((r) => r.dataset.row)).toEqual(VIEW.items.filter((i) => i.state === 'Put off').map((i) => i.key));
  });

  it('AC1 a newer map that says something new is drawn afresh, each group left open or shut as it was (DS-1974)', async () => {
    const { s } = await open(`/repos/${SLUG}`);
    await press('By root');
    const title = 'Failing checks, #52', count = () => group(title).querySelector('[data-holds]');
    const button = () => within(group(title)).getByRole('button', { name: /^(Show|Hide)/ }), table = () => group(title).querySelector('[data-sideways]');
    await press(`Show 2 tickets: ${title}`);
    button().focus();
    table().scrollLeft = 40;
    const again = (map) => act(async () => { s.map = map; await client.refetchQueries({ queryKey: [`/api/unblock/${SLUG}`] }); });
    const was = count();
    await again(mapBody(VIEW, { updating: true }));
    expect(was.isConnected).toBe(true);
    // One of the first group's tickets is now this one's, so both counts change.
    const [, one] = VIEW.items, to = VIEW.roots[1].id;
    await again(mapBody({ ...VIEW, items: VIEW.items.map((i) => (i === one ? { ...i, root: to, roots: [to] } : i)) }));
    expect(was.isConnected).toBe(false);
    expect([count().textContent, button().getAttribute('aria-expanded'), document.activeElement, table().scrollLeft]).toEqual(['3', 'true', button(), 40]);
    expect([...document.querySelectorAll('[data-root-group] [aria-expanded]')].map((b) => b.getAttribute('aria-expanded'))).toEqual(['true', 'true', 'false', 'false', 'false']);
  });

  it("a named batch's Queue holds only its own tickets", () => {
    const map = mapBody({ ...VIEW, items: VIEW.items.map((i) => (i.key === 'DEMO-142' ? { ...i, batch: 'DEMO-9' } : i)) });
    expect(groupsOf(map, 'DEMO-9').groups.map((g) => [g.row.title, g.items.map((i) => i.key)])).toEqual([['Epic pull request, #40', ['DEMO-142']]]);
    expect(groupsOf(map, 'DEMO-9').putOff).toBe(0);
  });

  it('AC5 opens the map from the Queue header', async () => {
    const { go } = await open(`/repos/${SLUG}`);
    await press('Unblock map');
    expect(go).toHaveBeenLastCalledWith(mapPath(SLUG));
  });

  it('keeps the list when the map cannot be read, and says why under By root', async () => {
    await open(`/repos/${SLUG}`, { map: { status: 404, body: { error: { code: 'repo', message: 'That is not a configured repo.' } } } });
    expect(document.querySelectorAll('[data-row]').length).toBeGreaterThan(0);
    await press('By root');
    expect(screen.getByText(/That is not a configured repo/)).toBeTruthy();
  });
});
