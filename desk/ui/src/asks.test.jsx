import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Inbox } from './inbox.jsx';
import { client } from './resources.js';
import { mapPath, ROUTES } from './routes.js';
import { json } from './test-server.js';
import { ASKS, INBOX, PROD, SLUG, SNAPSHOT } from './unblock.fixture.js';

const OTHER = { ...INBOX.items[0], id: 'shop:DEMO-700:parked', key: 'DEMO-700', ticket: 'DEMO-700', question: 'Which name goes on the invoice?' };
async function open({ list = INBOX, path = '/inbox', answer = { exit: 0, stdout: 'shop DEMO-501: answered\n', stderr: '' }, status = 200, next = null } = {}) {
  window.innerWidth = 1440;
  const s = { list, posts: [] }, go = vi.fn();
  s.get = vi.fn(async (url, o) => {
    if (o?.method === 'POST') { s.posts.push([url, JSON.parse(o.body)]); if (next) s.list = next; return json(answer, status); }
    return String(url).startsWith('/api/inbox') ? json(s.list) : json({ error: { code: 'not_held' } }, 404);
  });
  render(<Inbox get={s.get} snapshot={SNAPSHOT} go={go} path={path} routes={ROUTES} />);
  await waitFor(() => expect(document.querySelector('[data-skeleton]')).toBeNull());
  await act(async () => {});
  return { ...s, s, go };
}
const cards = () => [...document.querySelectorAll('[data-ask]')];
const card = (title) => cards().find((c) => c.getAttribute('aria-label') === title);
const press = (name, scope = screen) => act(async () => { fireEvent.click(scope.getByRole('button', { name })); });
const PRODS = 'One round of production OKs, 4 together', SIGN = 'Sign off the lesson scripts';
const detail = () => document.querySelector('[data-ask-detail]');

beforeEach(() => { globalThis.requestAnimationFrame = (f) => setTimeout(f, 0); Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); client.clear(); window.localStorage.clear(); });

describe('the Inbox grouped by root', () => {
  it('AC2 draws a card per root and action, the most freed first, and every other item after them once', async () => {
    await open({ list: { ...INBOX, items: [...INBOX.items, OTHER] } });
    expect(cards().map((c) => [c.getAttribute('aria-label'), c.querySelector('[data-tickets]').textContent])).toEqual([[SIGN, '10tickets'], ['Check the app on a phone', '6tickets'], [PRODS, '4tickets']]);
    expect(document.querySelector('[data-ask-lead]').textContent).toBe('Three answers cover 20 tickets. The one that frees the most comes first.');
    expect(card(PRODS).textContent).toContain('Recommended: Do them in one sitting, then answer approve');
    // Each of the groups' six items is on its group's card alone.
    expect([...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card)).toEqual([OTHER.id]);
  });

  it('AC3 one answer to a group is sent once, for every member', async () => {
    const { posts } = await open();
    await press(`Review and answer: ${PRODS}`);
    expect([...detail().querySelectorAll('[data-member]')].map((m) => m.dataset.member)).toEqual(PROD.map((r) => r.key));
    expect(within(detail()).getByRole('radio', { name: /approve/ }).checked).toBe(true);
    await press(/Record "approve" on all 4 tickets/);
    expect(posts).toEqual([['/api/asks', { seen: ASKS[2].seen, action: 'approve' }]]);
    expect(card(PRODS).textContent).toContain('Answered');
    expect(card(PRODS).textContent).toContain('Recorded on all 4 tickets.');
    expect(document.querySelector('[data-ask-lead]').textContent).toBe('Two answers left, covering 16 tickets.');
  });

  it('keeps an answered group where it was once the list has dropped it', async () => {
    await open({ next: { ...INBOX, items: INBOX.items.slice(0, 2), asks: ASKS.slice(0, 2) } });
    await press(`Not now: ${PRODS}`);
    expect(cards().map((c) => c.getAttribute('aria-label'))).toEqual([SIGN, 'Check the app on a phone', PRODS]);
    expect(card(PRODS).textContent).toContain('Put off on all 4 tickets.');
  });

  it('an answer some member refused says what happened to each, and is not shown as answered', async () => {
    const out = 'shop DEMO-501: answered\nDEMO-502: not recorded, as it asks something else since this list was built.';
    await open({ answer: { exit: 11, stdout: out, stderr: '' }, status: 409 });
    await press(`Review and answer: ${PRODS}`);
    await press(/Record "approve"/);
    expect(document.querySelector('[data-ask-failed]').textContent).toContain('DEMO-502: not recorded');
    expect(card(PRODS).textContent).not.toContain('Answered');
  });

  it('an answer that needs words waits for them, and sends them', async () => {
    const { posts } = await open();
    await press(`Review and answer: ${PRODS}`);
    fireEvent.click(within(detail()).getByRole('radio', { name: /answer/ }));
    const go = () => within(detail()).getByRole('button', { name: /Record "answer"/ });
    expect(go().disabled).toBe(true);
    fireEvent.change(within(detail()).getByRole('textbox'), { target: { value: 'Yes, after 18:00.' } });
    await act(async () => { fireEvent.click(go()); });
    expect(posts).toEqual([['/api/asks', { seen: ASKS[2].seen, action: 'answer', text: 'Yes, after 18:00.' }]]);
  });

  it('a group of one opens its own item, with its own answers', async () => {
    const { posts } = await open();
    await press(`Review and answer: ${SIGN}`);
    expect(detail()).toBeNull();
    expect(screen.getByRole('article', { name: 'DEMO-301 detail' })).toBeTruthy();
    await press(`Not now: ${SIGN}`);
    expect(posts[0][0]).toBe(`/api/repos/${SLUG}/tickets/DEMO-301/record`);
    expect(card(SIGN).textContent).toContain('Put off on DEMO-301.');
  });

  it('AC6 opens the map at the root the group is about', async () => {
    const { go } = await open();
    await press(`See it on the map: ${PRODS}`);
    expect(go).toHaveBeenLastCalledWith(mapPath(SLUG, PROD[0].id));
  });

  it("the map's link opens the group that holds the root", async () => {
    const { go } = await open({ path: `/inbox/root/${encodeURIComponent(PROD[2].id)}` });
    await waitFor(() => expect(detail()?.dataset.askDetail).toBe(ASKS[2].seen));
    expect(go).toHaveBeenLastCalledWith('/inbox', { replace: true });
  });

  it('j walks the groups, then the items after them', async () => {
    await open({ list: { ...INBOX, items: [...INBOX.items, OTHER] } });
    const j = () => act(async () => { fireEvent.keyDown(window, { key: 'j' }); });
    const at = () => detail()?.dataset.askDetail ?? document.querySelector('[data-detail] article')?.getAttribute('aria-label');
    const seen = [];
    for (let n = 0; n < 4; n++) { await j(); seen.push(at()); }
    expect(seen).toEqual(['DEMO-301 detail', 'DEMO-401 detail', ASKS[2].seen, 'DEMO-700 detail']);
  });

  it('a list with no groups read is the plain list', async () => {
    await open({ list: { ...INBOX, asks: null } });
    expect(cards()).toEqual([]);
    expect(document.querySelectorAll('[data-card]').length).toBe(6);
  });

  it('a production break stays on top as its own card', async () => {
    await open({ list: { ...INBOX, items: INBOX.items.map((i) => (i.key === 'DEMO-502' ? { ...i, production_broken: true } : i)) } });
    expect([...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card)).toEqual(['shop:DEMO-502:parked']);
    expect(cards()).toHaveLength(3);
  });
});
