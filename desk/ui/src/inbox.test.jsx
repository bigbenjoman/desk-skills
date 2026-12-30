import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blockedIn, Writes } from './connection.jsx';
import { HistoryScreen } from './history.jsx';
import { headline, Inbox, KIND_TIPS, recordCommand, Tabs } from './inbox.jsx';
import { client, INBOX_KEY, remember } from './resources.js';
import { json } from './test-server.js';
import { INBOX as GROUPED, PROD, SNAPSHOT as SHOP } from './unblock.fixture.js';

// Half a minute more, so a waited time read a moment later still rounds down to the same minute.
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000 - 30_000).toISOString();
const JIRA = 'https://jira.example.net/browse/';
const repo = (name, more = {}) => ({ id: `acme__${name}`, slug: `acme__${name}`, name, error: null, needs_you: 0, production_broken: [], jira_browse: JIRA, ...more });
const snapshot = (more = {}) => ({ at: new Date().toISOString(), needs_you: { count: 25 }, machine: { running: 7 },
  repos: [repo('studia-web'), repo('studia-zendesk'), repo('ai-agents'), repo('desk-skills')], ...more });

const Q3844 = "SV-3844 PR #2699 is an external-shape change with no live check possible from a worker (curl denied, no Sentry token, Merl previews behind Vercel Authentication, MERL_ROBIN_TOKEN unset): can someone with a Sentry token run the checks in the PR's Testing list and record a real payload for the fixture, or accept merging with them as post-merge checks? It blocks SV-4017; the head is a742f155.";
const item = (key, repoName, h, more = {}) => ({ id: `${repoName}:${key}:parked`, cause: null, kind: 'parked', repo: repoName, batch: repoName, key, ticket: key,
  since: hoursAgo(h), waited_s: Math.round(h * 3600), question: `${key} needs an answer`, note: null, behind: 0, production_broken: false, repo_level: false, pr: null, approve: null,
  actions: [{ action: 'resume', recommended: true, why: 'a worker finishes it once it has your answer', note: null, needs_text: true }, { action: 'not-now', recommended: false, why: null, note: null, needs_text: false }], ...more });

// 25 items across four repos, in needs-you's order (oldest first after the held).
const ITEMS = [
  item('SV-3844', 'studia-web', 8 * 24 + 19, { kind: 'session', question: Q3844, pr: 2699, behind: 1,
    actions: [{ action: 'resume', recommended: true, why: "Run the PR's Testing checks with a Sentry token, then record the real payload.", note: null, needs_text: true },
      { action: 'not-now', recommended: false, why: null, note: null, needs_text: false }, { action: 'drop', recommended: false, why: null, note: 'removes it from the batch', needs_text: false },
      { action: 'override d-12', recommended: false, why: null, note: 'took "fixture" on "Which payload?"', needs_text: true },
      { action: 'move', recommended: false, why: null, note: 'into another running batch: studia-web:w2', needs_text: true }] }),
  item('DS-651', 'desk-skills', 4 * 24, { approve: { kind: 'jira-comment', target: 'DS-651', body: 'Plan approved.\nBuilding starts once DS-606 merges.' } }),
  ...Array.from({ length: 13 }, (_, n) => item(`SV-${4000 + n}`, 'studia-web', 30 - n)),
  ...Array.from({ length: 10 }, (_, n) => item(`AIA-${200 + n}`, 'ai-agents', 12 - n, { kind: n % 2 ? 'pr' : 'plan' })),
];
const listOf = (items, more = {}) => ({ v: 1, generated_at: new Date(2026, 10, 26, 10, 7).toISOString(), settled: false, count: items.length, put_off: 0, items,
  settled_at: null, github: null, next_pass_at: null, next_checkin_at: null, ...more });

// The server: GETs read the list; POSTs (the writes) are kept in `posts` and answered with `answer`. A
// preload of a neighbour's ticket (preload.js) is kept in `preloads` and holds nothing.
function server(list = listOf(ITEMS)) {
  const s = { list, calls: [], posts: [], preloads: [], answer: { exit: 0, stdout: 'recorded\n', stderr: '' }, status: 200 };
  s.get = vi.fn((url, o) => {
    if (o?.method === 'POST') {
      const body = JSON.parse(o.body);
      s.posts.push({ url, body });
      return s.answerFor?.(url, body, s.posts.length) ?? s.write ?? Promise.resolve(json(s.answer, s.status));
    }
    if (o?.headers?.['X-Desk-Preload']) { s.preloads.push(url); return Promise.resolve(json({ error: { code: 'not_held' } }, 404)); }
    s.calls.push(url);
    return s.hold ?? Promise.resolve(json(s.list));
  });
  return s;
}
async function open({ list, snap = snapshot(), width = 1440, s = server(list) } = {}) {
  window.innerWidth = width;
  render(<Inbox get={s.get} snapshot={snap} />);
  if (!s.hold) await screen.findByRole('heading', { name: 'Inbox' }).then(() => waitFor(() => expect(document.querySelector('[data-skeleton]')).toBeNull()));
  return s;
}
const rows = () => [...document.querySelectorAll('[data-item]')];
const row = (key) => rows().find((r) => r.textContent.includes(key));
const key = (k) => act(() => { fireEvent.keyDown(window, { key: k }); });
const detail = () => document.querySelector('[data-detail]');
const repoTab = (name) => within(screen.getByRole('navigation', { name: 'Repos' })).getByRole('button', { name: new RegExp(`^${name}`) });

let clip;
beforeEach(() => {
  clip = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clip } });
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe('the Inbox opened from the menu-bar popover (DS-734)', () => {
  it('AC7 /inbox/<item> opens that item, and the route goes back to the Inbox', async () => {
    const go = vi.fn();
    const s = server();
    render(<Inbox get={s.get} snapshot={snapshot()} go={go} path={`/inbox/${encodeURIComponent('studia-web:SV-4003:parked')}`} />);
    await waitFor(() => expect(detail()).not.toBeNull());
    expect(go).toHaveBeenCalledWith('/inbox', { replace: true });
    expect(within(detail()).getAllByText('SV-4003').length).toBeGreaterThan(0);
    expect(row('SV-4003').getAttribute('aria-current')).toBe('true');
  });

  it('an item the popover lists that this window has not read yet is read again, then opened', async () => {
    const go = vi.fn();
    const s = server();
    window.innerWidth = 1440;
    const { rerender } = render(<Inbox get={s.get} snapshot={snapshot()} go={go} path="/inbox" />);
    await waitFor(() => expect(row('SV-4003')).toBeTruthy());
    const red = item('main', 'studia-web', 1);
    s.list = listOf([red, ...ITEMS]);
    const reads = s.calls.length;
    rerender(<Inbox get={s.get} snapshot={snapshot()} go={go} path={`/inbox/${encodeURIComponent(red.id)}`} />);
    expect(await screen.findByRole('article', { name: 'main detail' })).toBeTruthy();
    expect(s.calls.length).toBe(reads + 1);
    expect(row('main').getAttribute('aria-current')).toBe('true');
  });
});

describe('the repo tabs while the list is read (DS-1974)', () => {
  const tabs = () => within(screen.getByRole('navigation', { name: 'Repos' })).getAllByRole('button').map((b) => b.textContent.trim());
  const count = (name) => repoTab(name).querySelector('[data-count]');

  it('AC1 a tab holds the room of its count before it is known, and the count fills that room', async () => {
    client.clear();
    let answer;
    const s = server();
    s.hold = new Promise((ok) => { answer = ok; });
    await open({ s });
    const held = count('ai-agents');
    expect([held.textContent, held.className.includes('min-w-[3ch]')]).toEqual(['', true]);
    await act(async () => { answer(json(listOf(ITEMS))); });
    expect(count('ai-agents')).toBe(held);
    expect(held.textContent).toBe('10');
  });

  it('AC1 the tabs wait for the snapshot, then keep their order when a newer one ranks the repos another way', async () => {
    client.clear();
    window.innerWidth = 1440;
    const s = server();
    const page = (snap) => <Inbox get={s.get} snapshot={snap} />;
    const { rerender } = render(page(null));
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(tabs()).toEqual(['All items']);
    rerender(page(snapshot()));
    const first = tabs();
    expect(first.map((t) => t.split(' ')[0])).toEqual(['All', 'studia-web', 'studia-zendesk', 'ai-agents', 'desk-skills']);
    rerender(page(snapshot({ repos: [...snapshot().repos].reverse() })));
    expect(tabs()).toEqual(first);
  });

  it('AC1 a list read again draws its cards and the open item afresh when an item says something new, with the text being typed kept, and leaves them when nothing does', async () => {
    client.clear();
    window.innerWidth = 1440;
    const s = server();
    const page = (at) => <Inbox get={s.get} snapshot={snapshot({ inbox: { at, count: 25, needs_you: 25 } })} />;
    const { rerender } = render(page('a'));
    await waitFor(() => expect(rows().length).toBe(25));
    fireEvent.click(row('SV-4003'));
    fireEvent.click(within(detail()).getAllByRole('radio')[0]);
    fireEvent.click(within(detail()).getByRole('tab', { name: 'Jira' }));
    const box = () => within(detail()).getByRole('textbox');
    fireEvent.change(box(), { target: { value: 'use the new key' } });
    box().focus();
    box().setSelectionRange(4, 7);
    const was = { text: box(), card: row('SV-4005') };
    const again = async (at, items) => { s.list = listOf(items); const n = s.calls.length; rerender(page(at)); await waitFor(() => expect(s.calls.length).toBe(n + 1)); await act(async () => {}); };
    await again('b', ITEMS.map((i) => ({ ...i, waited_s: i.waited_s + 60 })));
    expect([box(), row('SV-4005')]).toEqual([was.text, was.card]);
    await again('c', ITEMS.map((i) => (i.key === 'SV-4003' ? { ...i, note: 'The key was rotated.', behind: 2, pr: 7 } : i)));
    expect([was.text.isConnected, was.card.isConnected]).toEqual([false, false]);
    expect([box().value, document.activeElement, box().selectionStart, box().selectionEnd]).toEqual(['use the new key', box(), 4, 7]);
    expect(within(detail()).getByRole('tab', { name: 'Jira' }).getAttribute('aria-selected')).toBe('true');
  });

  it('AC1 the stamp is drawn afresh when the filters after it arrive with the first item', async () => {
    client.clear();
    window.innerWidth = 1440;
    const s = server(listOf([]));
    const page = (at) => <Inbox get={s.get} snapshot={snapshot({ inbox: { at, count: 0, needs_you: 0 } })} />;
    const { rerender } = render(page('a'));
    const was = await screen.findByRole('button', { name: 'Check now' });
    // The tabs are not drawn over an empty list, and their room is held.
    expect([screen.queryByRole('navigation', { name: 'Repos' }), !!document.querySelector('[data-tabs-room]')]).toEqual([null, true]);
    s.list = listOf(ITEMS);
    rerender(page('b'));
    await screen.findByLabelText('Kind');
    expect(document.querySelector('[data-tabs-room]')).toBeNull();
    expect([was.isConnected, !!screen.getByRole('button', { name: 'Check now' })]).toEqual([false, true]);
  });
});

describe('viewing put-off items (DS-1847)', () => {
  const off = Array.from({ length: 3 }, (_, n) => item(`DS-${800 + n}`, 'desk-skills', 1, {
    put_off_at: '2026-12-21T10:00:00Z', until: '2026-12-23T17:00:00Z', entry_key: `off-${n}`,
  }));
  const list = () => listOf([], { put_off: 3, put_off_items: off });

  it('AC1–3,9 folds by default, reports its state and toggles all three rows', async () => {
    await open({ list: list() });
    const toggle = screen.getByRole('button', { name: 'Put off · 3' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(rows()).toHaveLength(0);
    expect(toggle.querySelector('svg').classList.contains('rotate-90')).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.querySelector('svg').classList.contains('rotate-90')).toBe(true);
    expect(rows()).toHaveLength(3);
    for (const i of off) {
      expect(row(i.key).textContent).toContain('◇');
      expect(row(i.key).textContent).toContain(i.kind);
      expect(row(i.key).textContent).toContain(i.question);
      expect(row(i.key).textContent).toContain(i.repo);
      expect(row(i.key).textContent).toContain('23 Dec');
    }
    fireEvent.click(toggle);
    expect(rows()).toHaveLength(0);
  });

  for (const keyboard of [false, true]) it(`AC4–6 brings back via ${keyboard ? 'E' : 'button'} and refreshes both lists`, async () => {
    const s = await open({ list: list() });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    fireEvent.click(row(off[0].key));
    expect(detail().textContent).toContain(off[0].question);
    expect(detail().textContent).toContain('21 Dec');
    expect(detail().textContent).toContain('23 Dec');
    expect(detail().textContent).toContain('sooner if its inputs change');
    s.list = listOf([off[0]], { put_off: 2, put_off_items: off.slice(1) });
    if (keyboard) key('e');
    else fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    await screen.findByRole('button', { name: 'Put off · 2' });
    expect(s.posts[0].url).toBe('/api/repos/acme__desk-skills/tickets/DS-800/bring-back');
    expect(within(screen.getByRole('list', { name: 'Needs you' })).getByRole('button', { name: /DS-800:/ })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Put off items' })).queryByRole('button', { name: /DS-800:/ })).toBeNull();
  });

  it('AC7 keeps a refused item and shows the server sentence', async () => {
    const s = await open({ list: list() });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    fireEvent.click(row(off[0].key));
    s.answer = { exit: 11, stderr: 'The question has changed. Read it again.' };
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    await screen.findByRole('alert');
    expect(detail().textContent).toContain(s.answer.stderr);
    expect(rows()).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Put off · 3' })).toBeTruthy();
  });

  it('AC7 a bring-back refused once another item is open is a notice whose Review opens the item with the server sentence', async () => {
    const s = await open({ list: list() });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    fireEvent.click(row(off[0].key));
    let answer;
    s.write = new Promise((r) => { answer = r; });
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    fireEvent.click(row(off[1].key));
    await act(async () => { answer(json({ error: { code: 'bring-back', message: 'Nothing is put off for DS-800.' } }, 400)); });
    expect(screen.getByRole('article', { name: 'DS-801 detail' }).querySelector('[role="alert"]')).toBeNull();
    fireEvent.click(within(document.querySelector('[data-late-failure]')).getByRole('button', { name: 'Review' }));
    expect(within(screen.getByRole('article', { name: 'DS-800 detail' })).getByRole('alert').textContent).toContain('Nothing is put off for DS-800.');
    // Asked again by itself since, its own detail says nothing of the refused bring-back.
    s.list = listOf([off[0]], { put_off: 2, put_off_items: off.slice(1) });
    key('r');
    await screen.findByRole('button', { name: 'Put off · 2' });
    expect(screen.getByRole('article', { name: 'DS-800 detail' }).querySelector('[data-outcome]')).toBeNull();
  });

  describe('a failed bring-back whose item is then in neither list', () => {
    // As the server sends them (needs-you-put-off.mjs's offJson): no `actions`, nor the rest of an Inbox item.
    const sent = off.map(({ id, kind, repo, batch, key, ticket, question, put_off_at, until, entry_key }) => ({ id, kind, repo, batch, key, ticket, question, by: 'ben', put_off_at, until, entry_key }));
    const without = () => listOf([], { put_off: 2, put_off_items: sent.slice(1) });
    const refusal = () => json({ error: { code: 'bring-back', message: 'Nothing is put off for DS-800.' } }, 400);
    const start = async () => {
      const s = await open({ list: listOf([], { put_off: 3, put_off_items: sent }) });
      fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
      fireEvent.click(row('DS-800'));
      return s;
    };

    it('closes the open item, and the Inbox still draws', async () => {
      const s = await start();
      s.answerFor = () => Promise.resolve(refusal());
      fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
      expect((await screen.findByRole('alert')).textContent).toContain('Nothing is put off for DS-800.');
      s.list = without();
      key('r');
      await screen.findByRole('button', { name: 'Put off · 2' });
      expect(screen.queryByRole('article')).toBeNull();
      fireEvent.click(row('DS-801'));
      expect(screen.getByRole('article', { name: 'DS-801 detail' })).toBeTruthy();
      expect(document.querySelector('[data-late-failure]')).toBeNull();
    });

    for (const first of ['refusal', 'read']) it(`takes the late notice and its Review away, the ${first} coming first`, async () => {
      const s = await start();
      let answer;
      s.write = new Promise((r) => { answer = r; });
      fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
      fireEvent.click(row('DS-801'));
      const refuse = () => act(async () => { answer(refusal()); });
      const read = async () => { s.list = without(); key('r'); await screen.findByRole('button', { name: 'Put off · 2' }); };
      if (first === 'refusal') {
        await refuse();
        expect(within(document.querySelector('[data-late-failure]')).getByRole('button', { name: 'Review' })).toBeTruthy();
        await read();
      } else {
        await read();
        await refuse();
      }
      expect(document.querySelector('[data-late-failure]')).toBeNull();
      expect(screen.getByRole('article', { name: 'DS-801 detail' })).toBeTruthy();
    });
  });

  it('bringing back an item just put off with E takes its toast and Undo away', async () => {
    const live = item('DS-700', 'desk-skills', 1);
    const s = await open({ list: listOf([live], { put_off: 3, put_off_items: off }) });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    fireEvent.click(row('DS-700'));
    s.list = listOf([], { put_off: 4, put_off_items: [{ ...live, put_off_at: '2026-12-21T10:00:00Z', until: '2026-12-28T17:00:00Z', entry_key: 'live' }, ...off] });
    key('e');
    await waitFor(() => expect(document.querySelector('[data-toast]')).toBeTruthy());
    key('r');
    await screen.findByRole('button', { name: 'Put off · 4' });
    fireEvent.click(row('DS-700'));
    s.list = listOf([live], { put_off: 3, put_off_items: off });
    key('e');
    await screen.findByRole('button', { name: 'Put off · 3' });
    expect(s.posts.map((p) => p.url.split('/').at(-1))).toEqual(['record', 'bring-back']);
    expect(document.querySelector('[data-toast]')).toBeNull();
  });

  it('AC5 of two batches\' items put off under one key, brings back the one selected', async () => {
    const push = (batch, n) => item('base-push', 'desk-skills', 1, { id: `${batch}:base-push:base-push`, ticket: null, kind: 'base-push', batch,
      question: `${batch} is behind main`, put_off_at: `2026-12-2${n}T10:00:00Z`, until: '2026-12-28T17:00:00Z', entry_key: 'same' });
    const older = push('desk-skills:E-1', 0), newer = push('desk-skills', 1);
    const s = await open({ list: listOf([], { put_off: 2, put_off_items: [newer, older] }) });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 2' }));
    fireEvent.click(rows().find((r) => r.dataset.item === older.id));
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(s.posts).toEqual([{ url: '/api/repos/acme__desk-skills/tickets/base-push/bring-back', body: { batch: 'desk-skills:E-1', entry_key: 'same' } }]));
    await act(async () => {});
  });

  it('AC4, AC6 with the keyboard alone, j and k walk from the list into the open put-off items, and E brings one back', async () => {
    const live = item('DS-700', 'desk-skills', 1);
    const s = await open({ list: listOf([live], { put_off: 3, put_off_items: off }) });
    const toggle = screen.getByRole('button', { name: 'Put off · 3' });
    key('j');
    key('j');
    expect(screen.getByRole('article', { name: 'DS-700 detail' })).toBeTruthy(); // folded: nothing past the list
    fireEvent.click(toggle);
    key('j');
    expect(screen.getByRole('article', { name: 'DS-800 detail' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(row('DS-800')));
    key('j');
    await waitFor(() => expect(document.activeElement).toBe(row('DS-801')));
    key('k');
    key('k');
    await waitFor(() => expect(document.activeElement).toBe(row('DS-700')));
    key('j');
    key('e');
    await waitFor(() => expect(s.posts.map((p) => p.url)).toEqual(['/api/repos/acme__desk-skills/tickets/DS-800/bring-back']));
    await act(async () => {});
  });

  it('AC4 with nothing else listed, j opens the first put-off item, and Tab reaches it from the line', async () => {
    await open({ list: list() });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    expect(rows().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    fireEvent.keyDown(row('DS-800'), { key: 'Enter' });
    expect(screen.getByRole('article', { name: 'DS-800 detail' })).toBeTruthy();
    key('j');
    expect(screen.getByRole('article', { name: 'DS-801 detail' })).toBeTruthy();
    expect(rows().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('an item put off with E while the line is open is stepped past from its new place once opened again', async () => {
    const [a, b] = [item('DS-700', 'desk-skills', 2), item('DS-701', 'desk-skills', 1)];
    const s = await open({ list: listOf([a, b], { put_off: 3, put_off_items: off }) });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    fireEvent.click(row('DS-700'));
    s.list = listOf([b], { put_off: 4, put_off_items: [{ ...a, put_off_at: '2026-12-21T10:00:00Z', until: '2026-12-28T17:00:00Z', entry_key: 'a' }, ...off] });
    key('e');
    await waitFor(() => expect(s.posts).toHaveLength(1));
    await act(async () => {});
    key('r');
    await screen.findByRole('button', { name: 'Put off · 4' });
    key('j'); // on through the list, from where it was put off
    expect(screen.getByRole('article', { name: 'DS-701 detail' })).toBeTruthy();
    key('j');
    expect(screen.getByRole('article', { name: 'DS-700 detail' })).toBeTruthy();
    key('j');
    expect(screen.getByRole('article', { name: 'DS-800 detail' })).toBeTruthy();
  });

  it('AC2 a put-off item is a 36 px row under the cards, and in a compact window still shows its kind and repo', async () => {
    const both = () => listOf([item('DS-700', 'desk-skills', 1)], { put_off: 3, put_off_items: off });
    const texts = (r) => [...r.children].map((c) => c.textContent);
    await open({ list: both() });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    expect(row('DS-700').closest('[data-card]')).toBeTruthy();
    expect(row('DS-800').closest('[data-card]')).toBeNull();
    expect(texts(row('DS-800'))).toEqual(['◇', 'DS-800', 'parked', 'DS-800 needs an answer', 'desk-skills', '23 Dec']);
    expect(row('DS-800').className).toContain('h-9');
    cleanup();
    await open({ list: both(), width: 1024 });
    fireEvent.click(screen.getByRole('button', { name: 'Put off · 3' }));
    const r = row('DS-800');
    expect(r.className).toContain('h-9');
    expect(r.querySelector('[data-kind-repo]').textContent).toBe('parked · desk-skills');
    expect(texts(r)).toEqual(['◇', 'DS-800', 'DS-800 needs an answerparked · desk-skills', '23 Dec']);
  });

  it('AC7 while writes are off, E on a put-off item sends nothing and its detail says why', async () => {
    const WHY = "Desk's own scripts are older than this app.";
    const s = server(list());
    window.innerWidth = 1440;
    render(<Writes.Provider value={WHY}><Inbox get={s.get} snapshot={snapshot()} /></Writes.Provider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Put off · 3' }));
    fireEvent.click(row('DS-800'));
    key('e');
    expect((await screen.findByRole('alert')).textContent).toContain(WHY);
    expect([s.posts, rows().length]).toEqual([[], 3]);
  });

  it('draws the detail, the ◇ and the chevron as the approved board does', async () => {
    await open({ list: list() });
    const toggle = screen.getByRole('button', { name: 'Put off · 3' });
    fireEvent.click(toggle);
    for (const c of ['[stroke-width:2.25]', 'ease-[cubic-bezier(.2,0,0,1)]', 'motion-reduce:transition-none']) expect(toggle.querySelector('svg').classList.contains(c)).toBe(true);
    const mark = [...row('DS-800').querySelectorAll('span')].find((x) => x.textContent === '◇');
    expect([mark.classList.contains('text-muted-fg'), mark.classList.contains('text-needs')]).toEqual([true, false]);
    fireEvent.click(row('DS-800'));
    const pane = screen.getByRole('article', { name: 'DS-800 detail' });
    expect([...pane.querySelector('[data-off-head]').children].map((x) => x.textContent)).toEqual(['◇', 'DS-800', 'parked', 'desk-skills']);
    const panel = within(pane.querySelector('[data-off-panel]'));
    expect(panel.getByText(/^Put off 21 Dec.*Comes back 23 Dec.*or sooner if its inputs change\.$/)).toBeTruthy();
    const back = panel.getByRole('button', { name: 'Bring back' });
    expect(back.classList.contains('bg-primary')).toBe(true);
    expect(back.querySelector('kbd').textContent).toBe('E');
    expect(back.getAttribute('aria-keyshortcuts')).toBe('e');
  });

  it('AC8 omits the line when none are put off', async () => {
    await open({ list: listOf([]) });
    expect(screen.queryByRole('button', { name: /Put off ·/ })).toBeNull();
  });
});

describe('the Inbox list', () => {
  it('AC1 lists the 25 items in needs-you\'s order, each with its key, kind tag, repo chip and waited time', async () => {
    const s = await open();
    expect(s.calls[0]).toBe('/api/inbox?settle=0');
    expect(rows().map((r) => r.dataset.item)).toEqual(ITEMS.map((i) => i.id));
    const r = within(row('SV-3844'));
    expect(r.getByText('SV-3844')).toBeTruthy();
    expect(r.getByText('session').getAttribute('title')).toBe('Only an interactive session can do this.');
    expect(row('SV-3844').querySelector('[data-repo]').textContent).toBe('studia-web');
    expect(row('SV-3844').querySelector('[data-waited]').textContent).toBe('8d 19h');
    expect(screen.getByText('25 need you · oldest 8d 19h')).toBeTruthy();
  });

  it('AC6 an item waited 8d 19h draws its waited time red', async () => {
    await open();
    expect(row('SV-3844').querySelector('[data-waited]').className).toContain('text-fail');
  });

  it('AC7 an item waited 4 days draws its waited time amber', async () => {
    await open();
    const w = row('DS-651').querySelector('[data-waited]');
    expect([w.textContent, w.className.includes('text-needs')]).toEqual(['4d 0h', true]);
    expect(row('SV-4000').querySelector('[data-waited]').className).toContain('text-muted-fg');
  });

  it('AC8 a production-broken park is pinned in a red group at the top, and the detail opens on it', async () => {
    const broken = item('SV-4021', 'studia-web', 0.25, { question: 'PRODUCTION BROKEN: course player 500s for every SCORM 1.2 package', production_broken: true });
    await open({ list: listOf([broken, ...ITEMS.slice(0, 3)]) });
    const list = screen.getByRole('list', { name: 'Needs you' });
    expect(list.firstChild.textContent).toBe('!Production broken · 1');
    expect(rows()[0].dataset.item).toBe(broken.id);
    expect(rows()[0].className).toContain('bg-fail-bg');
    expect(await screen.findByRole('article', { name: 'SV-4021 detail' })).toBeTruthy();
  });

  it('DS-1845 AC3 every row is a button named with its key and the first line of its need, and pressing one by name opens it', async () => {
    const multi = item('SV-4100', 'studia-web', 2, { question: 'Which payload?\nThe worker found two.' });
    await open({ list: listOf([multi, ...ITEMS]) });
    expect(rows()).toHaveLength(ITEMS.length + 1);
    for (const r of rows()) {
      const i = [multi, ...ITEMS].find((x) => x.id === r.dataset.item);
      expect([r.getAttribute('role'), r.getAttribute('aria-label')]).toEqual(['button', `${i.ticket}: ${i.question.split('\n')[0]}`]);
    }
    fireEvent.click(screen.getByRole('button', { name: 'SV-4100: Which payload?' }));
    expect(await screen.findByRole('article', { name: 'SV-4100 detail' })).toBeTruthy();
    expect(row('SV-4100').getAttribute('aria-current')).toBe('true');
  });

  it('DS-736 AC2 a clicked notification\'s route opens on that ticket\'s item, then the path goes back to /inbox', async () => {
    const s = server(listOf(ITEMS));
    const go = vi.fn();
    window.innerWidth = 1440;
    render(<Inbox get={s.get} snapshot={snapshot()} go={go} path="/inbox/studia__studia-web/SV-4007/parked" />);
    expect(await screen.findByRole('article', { name: 'SV-4007 detail' })).toBeTruthy();
    expect(row('SV-4007').getAttribute('aria-current')).toBe('true');
    expect(go).toHaveBeenCalledWith('/inbox', { replace: true });
  });

  it('DS-736 a route naming a ticket not in the list opens the Inbox as it is', async () => {
    const s = server(listOf(ITEMS));
    const go = vi.fn();
    window.innerWidth = 1440;
    render(<Inbox get={s.get} snapshot={snapshot()} go={go} path="/inbox/studia__studia-web/SV-9999/parked" />);
    await waitFor(() => expect(go).toHaveBeenCalledWith('/inbox', { replace: true }));
    expect(screen.getByText(/Choose an item to read its question/)).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('DS-1729 a route to an item newer than the saved list waits for the read, then opens it', async () => {
    const red = item('SV-4100', 'studia-web', 0.5);
    remember(INBOX_KEY, listOf(ITEMS));
    const s = server(listOf([red, ...ITEMS]));
    let answer;
    s.hold = new Promise((ok) => { answer = ok; });
    const go = vi.fn();
    window.innerWidth = 1440;
    render(<Inbox get={s.get} snapshot={snapshot()} go={go} path="/inbox/studia__studia-web/SV-4100/parked" />);
    // The saved list draws, and lacks the item: the route stays until the server's list answers.
    expect(row('SV-4000')).toBeTruthy();
    await act(async () => {});
    expect(go).not.toHaveBeenCalled();
    await act(async () => { answer(json(s.list)); });
    expect(await screen.findByRole('article', { name: 'SV-4100 detail' })).toBeTruthy();
    expect(go).toHaveBeenCalledWith('/inbox', { replace: true });
  });

  // The one saved item opens by itself, and the read that brings the linked one drops it (DS-1974).
  it.each([['ticket', '/inbox/acme__studia-web/SV-4100/parked', listOf([item('SV-4100', 'studia-web', 0.5)]), 'SV-4100 detail'],
    ['group', `/inbox/root/${encodeURIComponent(PROD[0].id)}`, GROUPED, `${GROUPED.asks[2].title} detail`]])('AC1 a link to a %s opens it though the same read drops the item that was open', async (_, path, next, name) => {
    remember(INBOX_KEY, listOf([ITEMS[0]]));
    const s = server(next);
    let answer;
    s.hold = new Promise((ok) => { answer = ok; });
    window.innerWidth = 1440;
    render(<Inbox get={s.get} snapshot={snapshot({ repos: [...snapshot().repos, ...SHOP.repos] })} go={vi.fn()} path={path} />);
    expect(screen.getByRole('article', { name: 'SV-3844 detail' })).toBeTruthy();
    await act(async () => { answer(json(s.list)); });
    expect(await screen.findByRole('article', { name })).toBeTruthy();
  });

  // Drawn outside act, as a browser does it: a MutationObserver sees the page before any effect that waits for a paint.
  it.each([['the only item, which opens by itself,', '/inbox', [ITEMS[0]], [true, 1]], ['an item the popover names', `/inbox/${encodeURIComponent(ITEMS[2].id)}`, ITEMS, [true, 25]],
    ["a link's one repo", '/inbox/repo/desk-skills', ITEMS, [false, 1]]])('AC1 over a saved list, %s is there in the first frame (DS-1974)', async (_, path, items, want) => {
    remember(INBOX_KEY, listOf(items));
    const s = server(listOf(items)), box = document.body.appendChild(document.createElement('div')), frames = [], env = globalThis.IS_REACT_ACT_ENVIRONMENT;
    window.innerWidth = 1440;
    const seen = new MutationObserver(() => frames.push([!!detail(), rows().length]));
    seen.observe(box, { childList: true, subtree: true });
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    const root = createRoot(box);
    try {
      root.render(<Inbox get={s.get} snapshot={snapshot()} go={() => {}} path={path} />);
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
      expect(frames[0]).toEqual(want);
    } finally {
      root.unmount();
      await new Promise((ok) => { setTimeout(ok, 0); });
      seen.disconnect();
      box.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = env;
    }
  });

  it('AC9 with nothing to answer it says so, with the running workers, the next pass and the next check-in', async () => {
    await open({ list: listOf([], { next_pass_at: new Date(2026, 10, 26, 10, 11).toISOString(), next_checkin_at: new Date(2026, 10, 26, 17, 0).toISOString() }) });
    expect(screen.getByRole('heading', { name: 'Nothing needs you' })).toBeTruthy();
    expect(screen.getByText('7 workers are running. The next pass is at 10:11, and the next check-in is at 17:00.')).toBeTruthy();
  });

  it('AC10 GitHub not answering: the stamp and the alert say so, with Try again', async () => {
    const s = await open({ list: listOf(ITEMS, { github: { ok: false, reason: 'down', detail: 'gh: HTTP 502' }, settled_at: new Date(2026, 10, 26, 10, 2).toISOString() }) });
    expect(screen.getByText('◌ As of 10:02 · GitHub did not answer')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain("Showing the last list. GitHub isn't answering (gh: HTTP 502), so new PR items may be missing.");
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(s.calls.at(-1)).toBe('/api/inbox?settle=1'));
    await waitFor(() => expect(screen.queryByText('Checking GitHub and Jira…')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(s.calls.filter((c) => c === '/api/inbox?settle=1').length).toBe(2));
  });

  it('AC11 GitHub signed out: it says so, with gh auth login and Check again', async () => {
    await open({ list: listOf(ITEMS, { github: { ok: false, reason: 'signin', detail: null } }) });
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText("GitHub sign-in has expired, so PR items can't be checked.")).toBeTruthy();
    expect(within(alert).getByText('gh auth login')).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Check again' })).toBeTruthy();
  });

  it('AC12 filtered to a repo with no items, it says how many others need Ben, with Clear filters', async () => {
    await open({ list: listOf(ITEMS.slice(0, 20)) });
    fireEvent.click(repoTab('studia-zendesk'));
    expect(screen.getByText('No items in studia-zendesk match these filters.')).toBeTruthy();
    expect(screen.getByText('20 others need you.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(rows().length).toBe(20);
  });

  it('AC13 before its data arrives, the list shows a skeleton, and so does the detail of an item a link names', async () => {
    const s = server();
    s.hold = new Promise(() => {});
    await open({ s });
    expect(document.querySelector('[data-skeleton="list"]').children.length).toBe(4);
    expect(detail()).toBeNull();
    cleanup();
    render(<Inbox get={s.get} snapshot={snapshot()} go={() => {}} path="/inbox/acme__studia-web/SV-4007/parked" />);
    expect(document.querySelector('[data-skeleton="detail"]')).toBeTruthy();
  });

  it('DS-1882 AC3 a first read that fails says so with Try again, which reads the list again', async () => {
    const s = server();
    s.hold = Promise.resolve(json({}, 500));
    await open({ s });
    const failed = await waitFor(() => { const n = document.querySelector('[data-blank]'); expect(n).toBeTruthy(); return n; });
    expect([failed.getAttribute('role'), within(failed).getByRole('heading').textContent]).toEqual(['alert', "The Inbox couldn't be read"]);
    expect([document.querySelector('[data-skeleton]'), detail(), screen.queryByRole('navigation', { name: 'Repos' })]).toEqual([null, null, null]);
    s.hold = null;
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rows().length).toBe(25));
  });

  it('DS-1882 at rest the cards have the whole width, and opening one puts its detail beside them', async () => {
    await open();
    expect([detail(), !!screen.getByText(/Choose an item to read its question/)]).toEqual([null, true]);
    fireEvent.click(screen.getByRole('button', { name: 'Review ticket: SV-4000' }));
    expect(screen.getByRole('article', { name: 'SV-4000 detail' })).toBeTruthy();
    expect(row('SV-4000').getAttribute('aria-current')).toBe('true');
  });

  it('DS-1882 Mark as read changes the mark only: the item stays listed, nothing is sent, and a new question is New again', async () => {
    const s = await open();
    const mark = (key) => row(key).querySelector('[data-read]').textContent;
    expect(mark('SV-3844')).toBe('New');
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read: SV-3844' }));
    expect([mark('SV-3844'), mark('DS-651'), rows().length, s.posts, detail()]).toEqual(['Read', 'New', 25, [], null]);
    cleanup();
    await open({ s });
    expect(mark('SV-3844')).toBe('Read');
    fireEvent.click(screen.getByRole('button', { name: 'Mark as unread: SV-3844' }));
    expect(mark('SV-3844')).toBe('New');
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read: SV-3844' }));
    cleanup();
    client.clear();
    await open({ list: listOf([{ ...ITEMS[0], question: 'SV-3844 asks something else' }]) });
    expect(mark('SV-3844')).toBe('New');
  });

  it('DS-1882 a card\'s heading and the text under it are the whole question', () => {
    expect(headline('PR #3 is green. Merge it on GitHub.')).toEqual({ head: 'PR #3 is green.', rest: 'Merge it on GitHub.' });
    expect(headline('Which payload?\nThe worker found two.')).toEqual({ head: 'Which payload?', rest: 'The worker found two.' });
    expect(headline(Q3844)).toEqual({ head: Q3844, rest: '' });
    expect(headline(null)).toEqual({ head: '', rest: '' });
  });

  it('AC14 r twice within a minute settles once, and the stamp reads Checking GitHub and Jira… while it runs', async () => {
    const s = await open();
    let done;
    s.hold = new Promise((r) => { done = r; });
    key('r');
    expect(screen.getByText('Checking GitHub and Jira…')).toBeTruthy();
    key('r');
    await act(async () => { done(json(listOf(ITEMS, { settled: true, github: { ok: true } }))); });
    s.hold = null;
    key('r');
    await waitFor(() => expect(screen.queryByText('Checking GitHub and Jira…')).toBeNull());
    expect(s.calls.filter((c) => c === '/api/inbox?settle=1').length).toBe(1);
  });

  it('AC15 j opens the next item in the detail and puts the focus ring on its row', async () => {
    await open();
    key('j');
    expect(screen.getByRole('article', { name: 'SV-3844 detail' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(row('SV-3844')));
    expect(row('SV-3844').className).toContain('focus-visible:after:shadow-[inset_0_0_0_2px_var(--focus)]');
    key('j');
    expect(screen.getByRole('article', { name: 'DS-651 detail' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(row('DS-651')));
  });

  it('DS-1734 AC1 the items either side of the open one have their tickets preloaded, the nearest first', async () => {
    const s = await open();
    key('j');
    await waitFor(() => expect(s.preloads).toEqual(['/api/repos/acme__desk-skills/tickets/DS-651', '/api/repos/acme__studia-web/tickets/SV-4000']));
    key('j');
    await waitFor(() => expect(s.preloads.slice(2)).toEqual(['/api/repos/acme__studia-web/tickets/SV-4000', '/api/repos/acme__studia-web/tickets/SV-3844',
      '/api/repos/acme__studia-web/tickets/SV-4001']));
  });

  it('DS-1734 AC1 beside a folded group, the item past it is preloaded, as j opens it, and none of its members are', async () => {
    const member = (n) => item(`SV-50${n}`, 'studia-web', 20 - n, { id: `studia-web:SV-50${n}:pr`, kind: 'pr', cause: 'one cause', pr: 3200 + n });
    const s = await open({ list: listOf([item('SV-5100', 'studia-web', 30), ...[10, 11, 12, 13, 14, 15].map(member), item('SV-5200', 'studia-web', 1)]) });
    key('j');
    await waitFor(() => expect(s.preloads).toEqual(['/api/repos/acme__studia-web/tickets/SV-5200']));
    key('j');
    await waitFor(() => expect(detail().textContent).toContain('SV-5200'));
  });

  it('AC16 at 1024 wide the list is 400 px beside a detail, Kind and Sort are one Filter button and the first three tabs stay out of More', async () => {
    await open({ width: 1024 });
    expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy();
    expect(screen.queryByLabelText('Kind')).toBeNull();
    fireEvent.click(row('SV-3844'));
    expect(document.querySelector('[data-list]').className).toContain('w-100');
    const tabs = within(detail()).getByRole('tablist');
    expect([...tabs.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['PR & CI', 'Jira', 'Decisions (1)']);
  });

  it('AC16 in Compact the tabs after the third collapse into More', () => {
    const four = ['One', 'Two', 'Three', 'Four'].map((label) => ({ id: label, label, body: <p>{label} body</p> }));
    render(<Tabs tabs={four} compact />);
    const tabs = screen.getByRole('tablist');
    expect([...tabs.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['One', 'Two', 'Three', 'More ▾']);
    fireEvent.click(within(tabs).getByText('More ▾'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Four' }));
    expect(screen.getByRole('tabpanel').textContent).toBe('Four body');
  });
});

describe('the Inbox detail', () => {
  it('AC3 SV-3844\'s question shows word for word under Needs your answer, its keys, PR numbers and SHAs as links', async () => {
    await open();
    fireEvent.click(row('SV-3844'));
    const q = detail().querySelector('[data-question]');
    expect(q.textContent).toBe(Q3844);
    expect(within(detail()).getByText('Needs your answer')).toBeTruthy();
    const links = [...q.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);
    expect(links).toEqual([['SV-3844', `${JIRA}SV-3844`], ['PR #2699', 'https://github.com/acme/studia-web/pull/2699'],
      ['SV-4017', `${JIRA}SV-4017`], ['a742f155', 'https://github.com/acme/studia-web/commit/a742f155']]);
  });

  it('AC4 a park holding a Jira comment shows its exact text in a bordered mono block with Copy and the caption', async () => {
    await open();
    fireEvent.click(row('DS-651'));
    const gate = detail().querySelector('[data-gate]');
    expect(gate.querySelector('pre').textContent).toBe('Plan approved.\nBuilding starts once DS-606 merges.');
    expect(gate.querySelector('pre').className).toContain('font-mono');
    expect(within(gate).getByText('Jira comment on DS-651')).toBeTruthy();
    expect(within(gate).getByText('This is the exact text that will be posted.')).toBeTruthy();
    fireEvent.click(within(gate).getByRole('button', { name: 'Copy the exact text' }));
    expect(clip).toHaveBeenCalledWith('Plan approved.\nBuilding starts once DS-606 merges.');
  });

  it('AC5 with option 1 chosen, Copy needs-you command copies the record command shown under the options', async () => {
    await open();
    fireEvent.click(row('SV-3844'));
    const copy = within(detail()).getByRole('button', { name: 'Copy needs-you command' });
    expect(copy.disabled).toBe(true);
    key('1');
    expect(within(detail()).getByRole('radio', { name: /resume/ }).checked).toBe(true);
    fireEvent.change(within(detail()).getByRole('textbox', { name: 'What should the worker do?' }), { target: { value: 'I added the token. Run the Testing checks.' } });
    const cmd = "node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3844 resume 'I added the token. Run the Testing checks.'";
    expect(detail().querySelector('[data-runs]').textContent).toBe(`Runs: ${cmd}`);
    fireEvent.click(copy);
    expect(clip).toHaveBeenCalledWith(cmd);
    expect(within(detail()).getByRole('button', { name: /^Send answer to SV-3844/ }).disabled).toBe(false);
  });

  it('a command needs its text quoted for the shell, and none for an action without text', () => {
    const i = ITEMS[0];
    expect(recordCommand(i, 'not-now')).toBe('node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3844 not-now');
    expect(recordCommand(i, 'resume', '')).toBeNull();
    expect(recordCommand(i, 'override d-12', 'keep it')).toBe("node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3844 override d-12 'keep it'");
    expect(recordCommand(i, 'move', '')).toBeNull();
    expect(recordCommand(i, 'move', 'studia-web:w2')).toBe('node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3844 move studia-web:w2');
    expect(recordCommand(i, 'resume', '=ls')).toBe("node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3844 resume '=ls'");
  });

  it('a proposal\'s reject, which needs no text, copies without any', () => {
    const p = { ...ITEMS[0], kind: 'proposal', key: 'proposal:SV-3844', actions: [{ action: 'promote', needs_text: true }, { action: 'reject', needs_text: false }] };
    expect(recordCommand(p, 'reject')).toBe('node ~/.claude/desk/bin/needs-you.mjs record studia-web proposal:SV-3844 reject');
    expect(recordCommand(p, 'promote', '')).toBeNull();
  });

  it('a shell reads the copied text back byte for byte, quotes, $, backticks and ! included', () => {
    const text = `it's "done" $HOME \`id\` $(id) !! !x \\ end`;
    const cmd = recordCommand(ITEMS[0], 'resume', text);
    const out = execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${cmd}`], { encoding: 'utf8', env: { HOME: '/home/ben', PATH: process.env.PATH } });
    expect(out.trimEnd().split('\n')).toEqual(['node', '/home/ben/.claude/desk/bin/needs-you.mjs', 'record', 'studia-web', 'SV-3844', 'resume', text]);
  });

  it('choosing move asks which batch, and copies nothing until one is named', async () => {
    await open();
    fireEvent.click(row('SV-3844'));
    fireEvent.click(within(detail()).getByRole('radio', { name: /^move/ }));
    const copy = within(detail()).getByRole('button', { name: 'Copy needs-you command' });
    expect(copy.disabled).toBe(true);
    fireEvent.change(within(detail()).getByRole('textbox', { name: 'Which batch should it move to?' }), { target: { value: 'studia-web:w2' } });
    expect(copy.disabled).toBe(false);
  });

  it('the list reads again when the snapshot\'s needs-you figures change', async () => {
    const s = server();
    window.innerWidth = 1440;
    const { rerender } = render(<Inbox get={s.get} snapshot={snapshot()} />);
    await waitFor(() => expect(s.calls.length).toBe(1));
    rerender(<Inbox get={s.get} snapshot={snapshot({ needs_you: { count: 24 } })} />);
    await waitFor(() => expect(s.calls.length).toBe(2));
  });
});

// ---- DS-737: answering from the Inbox
const at = (h, m) => new Date(2026, 10, 26, h, m);
const notNow = { action: 'not-now', recommended: false, why: null, note: null, needs_text: false };
const button = (name) => within(detail()).getByRole('button', { name });
const radio = (name) => within(detail()).getByRole('radio', { name });
// Opened more than a second ago: ⏎ answers.
const later = () => vi.setSystemTime(new Date(Date.now() + 1500));
const sendResume = async (s, text = 'I added the token. Run the Testing checks.') => {
  fireEvent.click(row('SV-3844'));
  key('1');
  fireEvent.change(within(detail()).getByRole('textbox', { name: 'What should the worker do?' }), { target: { value: text } });
  fireEvent.click(button(/^Send answer to SV-3844/));
};

describe('answering from the Inbox', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(10, 14)); });
  afterEach(() => { vi.useRealTimers(); delete window.desk; });

  it('AC1 Send answer runs the record for that answer and text, reads "Sending answer…" and locks the options until it exits', async () => {
    const s = await open();
    let exit;
    s.write = new Promise((r) => { exit = r; });
    await sendResume(s);
    expect(s.posts).toEqual([{ url: '/api/repos/acme__studia-web/tickets/SV-3844/record', body: { action: 'resume', text: 'I added the token. Run the Testing checks.', batch: 'studia-web' } }]);
    expect(within(detail()).getByRole('button', { name: /Sending answer…/ }).disabled).toBe(true);
    expect(within(detail()).getAllByRole('radio').every((r) => r.matches(':disabled'))).toBe(true);
    key('Escape');
    expect(detail().querySelector('article')).toBeTruthy();
    await act(async () => { exit(json({ exit: 11, stdout: 'no\n', stderr: '' }, 409)); });
    expect(within(detail()).getAllByRole('radio').some((r) => r.matches(':disabled'))).toBe(false);
  });

  it('AC2 exit 0 collapses the question to what was sent, the record line in mono, and the row leaves the list', async () => {
    const s = await open({ list: listOf(ITEMS, { next_pass_at: at(10, 17).toISOString() }) });
    s.answer = { exit: 0, stdout: "recorded studia-web SV-3844 resume \"I added the token.\"\n", stderr: '' };
    await sendResume(s);
    expect(await within(detail()).findByText('Answer sent to SV-3844 at 10:14.')).toBeTruthy();
    expect(within(detail()).getByText('The worker picks it up at the next pass (10:17).')).toBeTruthy();
    const line = detail().querySelector('[data-record-line]');
    expect([line.textContent, line.className.includes('font-mono')]).toEqual(['recorded studia-web SV-3844 resume "I added the token."', true]);
    expect(detail().querySelector('[data-question]')).toBeNull();
    expect(row('SV-3844')).toBeUndefined();
    // A reload from the confirmation brings back none of the answer just sent.
    await act(async () => {});
    window.dispatchEvent(new Event('pagehide'));
    const keptAnswer = Object.keys(sessionStorage).filter((k) => /^desk:kept:inbox:(chosen|draft):/.test(k)).map((k) => sessionStorage.getItem(k)).sort();
    expect(keptAnswer).toEqual(['""', 'null']);
  });

  it('AC3 a recorded answer stays in the detail and offers Next: with the next item\'s first line and j', async () => {
    const s = await open();
    await sendResume(s);
    const next = await waitFor(() => { const n = detail().querySelector('[data-next]'); expect(n).toBeTruthy(); return n; });
    expect(screen.getByRole('article', { name: 'SV-3844 detail' })).toBeTruthy();
    expect([next.textContent.includes('Next:'), next.textContent.includes('DS-651'), next.textContent.includes('DS-651 needs an answer'), next.querySelector('kbd')?.textContent]).toEqual([true, true, true, 'j']);
    key('j');
    expect(screen.getByRole('article', { name: 'DS-651 detail' })).toBeTruthy();
  });

  it('AC4 exit 10 shows a neutral "Nothing changed:" with the command\'s stdout as written', async () => {
    const s = await open();
    s.answer = { exit: 10, stdout: 'nothing to do: SV-3844 PR #2699 is MERGED (10:02 by bigbenjoman)\n', stderr: '' };
    s.status = 202;
    await sendResume(s);
    const note = await waitFor(() => { const n = detail().querySelector('[data-outcome="nothing"]'); expect(n).toBeTruthy(); return n; });
    expect([note.getAttribute('role'), note.textContent]).toEqual(['status', 'Nothing changed:nothing to do: SV-3844 PR #2699 is MERGED (10:02 by bigbenjoman)']);
  });

  it('an exit 0 reply whose first line says ": nothing recorded." shows Nothing changed and keeps the row', async () => {
    const s = await open();
    s.answer = { exit: 0, stdout: 'studia-web SV-3844: run /desk-autopilot admit SV-3844 instead: nothing recorded.\n', stderr: '' };
    await sendResume(s);
    const note = await waitFor(() => { const n = detail().querySelector('[data-outcome="nothing"]'); expect(n).toBeTruthy(); return n; });
    expect(note.textContent).toBe('Nothing changed:studia-web SV-3844: run /desk-autopilot admit SV-3844 instead: nothing recorded.');
    expect(row('SV-3844')).toBeTruthy();
  });

  it('a session item\'s open, which says "not requeued (…)" and records nothing, shows Nothing changed and keeps the row', async () => {
    const s = await open();
    s.answer = { exit: 0, stdout: 'studia-web SV-3844: not requeued (it needs a plan or design agreed with you first). Open an interactive session in ~/studia/web and run /desk-ticket SV-3844.\n', stderr: '' };
    await sendResume(s);
    await waitFor(() => expect(detail().querySelector('[data-outcome="nothing"]')).toBeTruthy());
    expect(row('SV-3844')).toBeTruthy();
  });

  it('a noted item\'s done, which ends "done records nothing.", shows Nothing changed and keeps the row', async () => {
    const stalled = item('SV-3990', 'studia-web', 3, { kind: 'stalled', actions: [{ action: 'done', recommended: true, why: 'once a pass runs again this item leaves the list; done records nothing', note: null, needs_text: false }, notNow] });
    const s = await open({ list: listOf([stalled, ...ITEMS.slice(0, 2)]) });
    s.answer = { exit: 0, stdout: 'studia-web SV-3990: noted: this item goes once a pass runs again; done records nothing.\n', stderr: '' };
    fireEvent.click(row('SV-3990'));
    fireEvent.click(radio(/^done/));
    fireEvent.click(detail().querySelector('[data-actions] button'));
    await waitFor(() => expect(detail().querySelector('[data-outcome="nothing"]')).toBeTruthy());
    expect(row('SV-3990')).toBeTruthy();
  });

  it('an answer whose reply happens to end "records nothing." is still sent', async () => {
    const s = await open();
    s.answer = { exit: 0, stdout: 'studia-web SV-3844: resumed. Copied ~/Desktop/audit records nothing.\n', stderr: '' };
    await sendResume(s);
    expect(await within(detail()).findByText('Answer sent to SV-3844 at 10:14.')).toBeTruthy();
    expect(row('SV-3844')).toBeUndefined();
  });

  it('AC5 exit 11 shows "Desk didn\'t record that" with stdout under the action bar, keeps the text, and Choose another answer focuses the options', async () => {
    const s = await open();
    const refusal = "SV-3844's worktree holds work origin does not have (3 unpushed commits): push or discard it first.";
    s.answer = { exit: 11, stdout: `${refusal}\n`, stderr: '' };
    s.status = 409;
    await sendResume(s, 'keep this text');
    const alert = await within(detail()).findByRole('alert');
    expect(within(alert).getByText("Desk didn't record that")).toBeTruthy();
    expect(alert.querySelector('pre').textContent).toBe(refusal);
    expect(detail().querySelector('[data-actions]').compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(detail()).getByRole('textbox', { name: 'What should the worker do?' }).value).toBe('keep this text');
    fireEvent.click(within(alert).getByRole('button', { name: 'Choose another answer' }));
    expect(document.activeElement).toBe(radio(/resume/));
  });

  it('a 400 from the route shows its message, never a generic one', async () => {
    const s = await open();
    s.answer = { error: { code: 'action', message: 'studia-web SV-3844 does not offer resume (it offers not-now).' } };
    s.status = 400;
    await sendResume(s);
    const alert = await within(detail()).findByRole('alert');
    expect(alert.querySelector('pre').textContent).toBe('studia-web SV-3844 does not offer resume (it offers not-now).');
  });

  it('AC6 ⏎ within a second of opening records nothing, scrolls the question into view and says to read it first', async () => {
    const s = await open();
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    fireEvent.click(row('SV-4000'));
    scrolled.mockClear(); // opening it scrolled its card into view
    key('2');
    key('Enter');
    expect(s.posts).toEqual([]);
    expect(scrolled).toHaveBeenCalled();
    expect(within(detail()).getByText('Read the question first, then press ⏎.')).toBeTruthy();
    later();
    key('Enter');
    await waitFor(() => expect(s.posts).toEqual([{ url: '/api/repos/acme__studia-web/tickets/SV-4000/record', body: { action: 'not-now', batch: 'studia-web' } }]));
  });

  it('AC6 ⏎ on a list row opens it and records nothing', async () => {
    const s = await open();
    fireEvent.click(row('SV-4000'));
    key('2');
    later();
    fireEvent.keyDown(row('SV-4001'), { key: 'Enter' });
    expect([s.posts.length, screen.getByRole('article').getAttribute('aria-label')]).toEqual([0, 'SV-4001 detail']);
  });

  it('AC7 2 selects option 2 and records nothing', async () => {
    const s = await open();
    fireEvent.click(row('SV-4000'));
    later();
    key('2');
    expect(radio(/not-now/).checked).toBe(true);
    expect(s.posts).toEqual([]);
  });

  it('AC8 with no option chosen, Record answer is off with the tooltip "Choose an answer first."', async () => {
    await open();
    fireEvent.click(row('SV-4000'));
    const b = button(/^Record answer/);
    expect([b.disabled, b.closest('[title]')?.getAttribute('title')]).toEqual([true, 'Choose an answer first.']);
  });

  it('AC9 an option that needs text opens the field, its helper, a 2,000 cap and a counter after 1,500', async () => {
    await open();
    fireEvent.click(row('SV-4000'));
    fireEvent.click(radio(/resume/));
    const field = within(detail()).getByRole('textbox', { name: 'What should the worker do?' });
    expect(within(detail()).getByText("Don't paste tokens or passwords. This text is saved and passed on as written.")).toBeTruthy();
    expect(field.maxLength).toBe(2000);
    expect(button(/^Send answer to SV-4000/).closest('[title]')?.getAttribute('title')).toBe('Say what to do first.');
    fireEvent.change(field, { target: { value: 'x'.repeat(1500) } });
    expect(within(detail()).queryByText(/\/ 2,000/)).toBeNull();
    fireEvent.change(field, { target: { value: 'x'.repeat(1501) } });
    expect(within(detail()).getByText('1,501 / 2,000')).toBeTruthy();
  });

  it('⌘⏎ in the text field sends it, once the question has been read', async () => {
    const s = await open();
    fireEvent.click(row('SV-4000'));
    fireEvent.click(radio(/resume/));
    const field = within(detail()).getByRole('textbox', { name: 'What should the worker do?' });
    fireEvent.change(field, { target: { value: 'go on' } });
    later();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(s.posts).toEqual([]);
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(s.posts.map((p) => p.body)).toEqual([{ action: 'resume', text: 'go on', batch: 'studia-web' }]));
  });
});

describe('drop, in two steps', () => {
  const SV3957 = item('SV-3957', 'studia-web', 2, { kind: 'stopped', question: 'SV-3957 stopped: its worker ended', actions: [
    { action: 'requeue', recommended: true, why: 'its worker ended cleanly', note: null, needs_text: false },
    { action: 'drop', recommended: false, why: null, note: 'removes it from the batch', needs_text: false }] });
  const SV3880 = item('SV-3880', 'studia-web', 18, { kind: 'worktree', question: 'SV-3880 worktree in use by another session', actions: [
    { action: 'start', recommended: true, why: null, note: null, needs_text: false }, { action: 'drop', recommended: false, why: null, note: null, needs_text: false }] });
  const CONFIRM = "Drop SV-3957? This deletes it from the batch and removes its worktree. It can't be undone. To bring it back, run /desk-admit.";
  const openDrop = async (s) => {
    await open({ s });
    fireEvent.click(row('SV-3957'));
    const d = within(detail());
    fireEvent.click(d.getByRole('radio', { name: /^drop/ }));
    return d;
  };

  it('AC6 choosing drop runs nothing and the primary button reads "Drop SV-3957…"', async () => {
    const s = server(listOf([SV3957, ...ITEMS.slice(0, 2)]));
    const d = await openDrop(s);
    expect(d.getByRole('button', { name: /^Drop SV-3957…/ }).disabled).toBe(false);
    expect(s.posts).toEqual([]);
    expect(detail().querySelector('[data-confirm]')).toBeNull();
  });

  it('AC6 drop\'s number key only chooses it', async () => {
    const s = server(listOf([SV3957, ...ITEMS.slice(0, 2)]));
    await open({ s });
    fireEvent.click(row('SV-3957'));
    key('2');
    expect(within(detail()).getByRole('radio', { name: /^drop/ }).checked).toBe(true);
    expect([s.posts, detail().querySelector('[data-confirm]')]).toEqual([[], null]);
  });

  it('AC7 pressing "Drop SV-3957…" swaps the action bar in place for the confirm, with Keep SV-3957 focused', async () => {
    const s = server(listOf([SV3957, ...ITEMS.slice(0, 2)]));
    const d = await openDrop(s);
    fireEvent.click(d.getByRole('button', { name: /^Drop SV-3957…/ }));
    const c = detail().querySelector('[data-confirm="drop"]');
    expect(c.querySelector('p').textContent).toBe(CONFIRM);
    expect(detail().querySelector('[data-actions]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(c).getAllByRole('button').map((b) => b.textContent)).toEqual(['Keep SV-3957', 'Drop SV-3957']);
    await waitFor(() => expect(document.activeElement.textContent).toBe('Keep SV-3957'));
    expect(s.posts).toEqual([]);
  });

  it('AC8 Esc in the confirm drops nothing and puts the focus back on the drop option', async () => {
    const s = server(listOf([SV3957, ...ITEMS.slice(0, 2)]));
    const d = await openDrop(s);
    fireEvent.click(d.getByRole('button', { name: /^Drop SV-3957…/ }));
    await waitFor(() => expect(document.activeElement.textContent).toBe('Keep SV-3957'));
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(d.getByRole('radio', { name: /^drop/ })));
    expect([s.posts, detail().querySelector('[data-confirm]'), !!screen.queryByRole('article', { name: 'SV-3957 detail' })]).toEqual([[], null, true]);
    // Esc with the focus anywhere else keeps it too, and leaves the item open.
    fireEvent.click(d.getByRole('button', { name: /^Drop SV-3957…/ }));
    document.activeElement.blur();
    key('Escape');
    expect([s.posts, detail().querySelector('[data-confirm]'), !!screen.queryByRole('article', { name: 'SV-3957 detail' })]).toEqual([[], null, true]);
  });

  it('AC9 Drop SV-3957 runs the drop and, on exit 0, says it was dropped with the command\'s output and no undo', async () => {
    const s = server(listOf([SV3957, ...ITEMS.slice(0, 2)]));
    let finish;
    s.write = new Promise((r) => { finish = r; });
    const d = await openDrop(s);
    fireEvent.click(d.getByRole('button', { name: /^Drop SV-3957…/ }));
    fireEvent.click(within(detail().querySelector('[data-confirm]')).getByRole('button', { name: 'Drop SV-3957' }));
    await waitFor(() => expect(s.posts).toEqual([{ url: '/api/repos/acme__studia-web/tickets/SV-3957/record', body: { action: 'drop', batch: 'studia-web' } }]));
    expect(within(detail()).getByText('Dropping SV-3957…')).toBeTruthy();
    // The clock stands still from here, so the minute stamped on the drop is the one read below.
    vi.useFakeTimers({ toFake: ['Date'] });
    let done;
    let at;
    try {
      await act(async () => { finish(json({ exit: 0, stdout: 'studia-web SV-3957: dropped SV-3957 (queue.mjs drop); Jira is left as it is.\n', stderr: '' })); });
      at = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      done = await waitFor(() => { const n = detail().querySelector('[data-recorded]'); expect(n).toBeTruthy(); return n; });
    } finally { vi.useRealTimers(); }
    expect(within(done).getByText(`Dropped SV-3957 at ${at}. Its worktree was removed. /desk-admit brings it back.`)).toBeTruthy();
    expect(done.querySelector('[data-record-line]').textContent).toBe('studia-web SV-3957: dropped SV-3957 (queue.mjs drop); Jira is left as it is.');
    expect(within(detail()).queryByRole('button', { name: /undo/i })).toBeNull();
    expect(document.querySelector('[data-toast]')).toBeNull();
    expect(row('SV-3957')).toBeUndefined();
  });

  it('AC10 a drop refused because the worktree holds unpushed commits shows the refusal as written and SV-3880 stays listed', async () => {
    const REFUSAL = "studia-web SV-3880: drop refused: SV-3880's worktree ~/studia/studia-web/.worktrees/SV-3880 holds work origin does not have (3 commit(s) not pushed: a1b2c3d): push or discard it, then drop SV-3880 again. Nothing was dropped";
    const s = server(listOf([SV3880, ...ITEMS.slice(0, 2)]));
    s.answer = { exit: 11, stdout: `${REFUSAL}\n`, stderr: '' };
    s.status = 409;
    await open({ s });
    fireEvent.click(row('SV-3880'));
    const d = within(detail());
    fireEvent.click(d.getByRole('radio', { name: /^drop/ }));
    fireEvent.click(d.getByRole('button', { name: /^Drop SV-3880…/ }));
    fireEvent.click(within(detail().querySelector('[data-confirm]')).getByRole('button', { name: 'Drop SV-3880' }));
    const alert = await waitFor(() => { const n = detail().querySelector('[data-outcome="refused"]'); expect(n).toBeTruthy(); return n; });
    expect(alert.querySelector('pre').textContent).toBe(REFUSAL);
    expect(row('SV-3880')).toBeTruthy();
    expect(detail().querySelector('[data-confirm]')).toBeNull();
  });

  it('AC11 # does nothing in the Inbox', async () => {
    const s = server(listOf([SV3957, ...ITEMS.slice(0, 2)]));
    const d = await openDrop(s);
    const before = document.body.innerHTML;
    key('#');
    expect([s.posts, document.body.innerHTML === before, d.getByRole('radio', { name: /^drop/ }).checked]).toEqual([[], true, true]);
  });
});

describe('a group with one cause', () => {
  const CAUSE = 'acme__studia-web:approval:Review gate needs an agent-pullbot review';
  const PRS = ['SV-3952', 'SV-3960', 'SV-3961', 'SV-3962', 'SV-3963', 'SV-3964', 'SV-3965', 'SV-3966', 'SV-3967'];
  const member = (k, n, more = {}) => item(k, 'studia-web', 24 - n, { id: `studia-web:${k}:pr`, kind: 'pr', cause: CAUSE, pr: 3113 - n,
    question: `${k} #${3113 - n} needs agent-pullbot's review before it merges`, actions: [
      { action: 'done', recommended: true, why: 'the review is posted', note: null, needs_text: false },
      { action: 'not-now', recommended: false, why: null, note: null, needs_text: false },
      { action: 'drop', recommended: false, why: null, note: null, needs_text: false }], ...more });
  const GROUP = PRS.map((k, n) => member(k, n));
  const openGroup = async (s, n = 9) => {
    await open({ s });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Apply to all ${n}: `) }));
    return within(detail());
  };

  it('AC1 Apply to all 9 opens the shared cause as the question and all 9 members, each checked and each showing its own text', async () => {
    const s = server(listOf([...GROUP, ...ITEMS.slice(0, 2)]));
    await open({ s });
    const g = document.querySelector('[data-group]');
    expect(g.textContent).toContain('Review gate needs an agent-pullbot review · 9 PRs · studia-web · oldest 1d 0h');
    // Nine members: folded by default, so the list shows the group row and not its rows.
    expect(row('SV-3960')).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Apply to all 9: Review gate needs an agent-pullbot review' }));
    const d = within(detail());
    expect(detail().querySelector('[data-question]').textContent).toBe('Review gate needs an agent-pullbot review');
    const boxes = d.getAllByRole('checkbox');
    expect(boxes.map((b) => [b.getAttribute('aria-label'), b.checked])).toEqual(PRS.map((k) => [`Include ${k}`, true]));
    fireEvent.click(d.getByRole('button', { name: "Show SV-3960's question" }));
    expect(detail().querySelector('[data-member="studia-web:SV-3960:pr"] [data-member-question]').textContent).toBe(GROUP[1].question);
  });

  it('a group of five or fewer is open in the list, its members indented under it', async () => {
    await open({ list: listOf([...GROUP.slice(0, 3), ...ITEMS.slice(0, 2)]) });
    expect(row('SV-3960').closest('[data-members]').className).toContain('pl-5');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse the group: Review gate needs an agent-pullbot review' }));
    expect(row('SV-3960')).toBeUndefined();
  });

  it('AC2 with SV-3960 unchecked, Record "done" for 8 runs the record once for each of the 8, in turn, and never for SV-3960', async () => {
    const s = server(listOf([...GROUP, ...ITEMS.slice(0, 2)]));
    const d = await openGroup(s);
    fireEvent.click(d.getByRole('checkbox', { name: 'Include SV-3960' }));
    fireEvent.click(d.getByRole('radio', { name: /^done/ }));
    fireEvent.click(d.getByRole('button', { name: /^Record "done" for 8/ }));
    await waitFor(() => expect(s.posts.length).toBe(8));
    expect(s.posts.map((p) => [p.url.split('/')[5], p.body])).toEqual(PRS.filter((k) => k !== 'SV-3960').map((k) => [k, { action: 'done', batch: 'studia-web' }]));
    await waitFor(() => expect(detail().querySelector('[data-group-outcome="done"]')).toBeTruthy());
    expect(rows().map((r) => r.dataset.item)).toEqual(['studia-web:SV-3960:pr', ...ITEMS.slice(0, 2).map((i) => i.id)]);
  });

  it('AC3 the third of 5 refused: 1 and 2 stay recorded, 3 to 5 are listed as not applied with 3\'s refusal as written', async () => {
    const REFUSED = 'studia-web SV-3961: done refused: PR #3111 still has no agent-pullbot review';
    const s = server(listOf([...GROUP.slice(0, 5), ...ITEMS.slice(0, 2)]));
    s.answerFor = (url) => (url.includes('/SV-3961/') ? Promise.resolve(json({ exit: 11, stdout: `${REFUSED}\n`, stderr: '' }, 409)) : null);
    const d = await openGroup(s, 5);
    fireEvent.click(d.getByRole('radio', { name: /^done/ }));
    fireEvent.click(d.getByRole('button', { name: /^Record "done" for 5/ }));
    const alert = await waitFor(() => { const n = detail().querySelector('[data-group-outcome="stopped"]'); expect(n).toBeTruthy(); return n; });
    expect(s.posts.map((p) => p.url.split('/')[5])).toEqual(['SV-3952', 'SV-3960', 'SV-3961']);
    expect(within(alert).getByText('2 recorded, 3 not applied')).toBeTruthy();
    expect(alert.querySelector('pre').textContent).toBe(REFUSED);
    expect(alert.querySelector('[data-not-applied]').textContent).toBe('Not applied: SV-3961, SV-3962, SV-3963');
    expect(rows().map((r) => r.dataset.item).filter((id) => id.endsWith(':pr'))).toEqual(['studia-web:SV-3961:pr', 'studia-web:SV-3962:pr', 'studia-web:SV-3963:pr']);
    // Once it has stopped, ⏎ and a number key record nothing more: the rest wait for Ben.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      later();
      key('2');
      key('Enter');
      await act(async () => {});
      expect(s.posts.length).toBe(3);
    } finally { vi.useRealTimers(); }
  });

  it('a member recorded for a live session\'s batch shows its MESSAGE to pass on, beside its ✓', async () => {
    const s = server(listOf([...GROUP.slice(0, 2), ...ITEMS.slice(0, 2)]));
    s.answerFor = (url) => (url.includes('/SV-3960/')
      ? Promise.resolve(json({ exit: 0, stdout: 'studia-web SV-3960: done recorded\nMESSAGE desk-autopilot-web: SV-3960 done\n', stderr: '' })) : null);
    const d = await openGroup(s, 2);
    fireEvent.click(d.getByRole('radio', { name: /^done/ }));
    fireEvent.click(d.getByRole('button', { name: /^Record "done" for 2/ }));
    await waitFor(() => expect(detail().querySelector('[data-group-outcome="done"]')).toBeTruthy());
    expect(detail().querySelector('[data-member="studia-web:SV-3952:pr"] [data-message]')).toBeNull();
    const m = detail().querySelector('[data-member="studia-web:SV-3960:pr"] [data-message]');
    expect(m.querySelector('pre').textContent).toBe('MESSAGE desk-autopilot-web: SV-3960 done');
  });

  it('the group detail answers the members its row counts: a production-broken one with the same cause is not among them', async () => {
    const broken = member('SV-3990', 10, { production_broken: true });
    const s = server(listOf([broken, ...GROUP.slice(0, 2), ...ITEMS.slice(0, 2)]));
    const d = await openGroup(s, 2);
    expect(d.getAllByRole('checkbox').map((b) => b.getAttribute('aria-label'))).toEqual(['Include SV-3952', 'Include SV-3960']);
    fireEvent.click(d.getByRole('radio', { name: /^done/ }));
    fireEvent.click(d.getByRole('button', { name: /^Record "done" for 2/ }));
    await waitFor(() => expect(s.posts.length).toBe(2));
    expect(s.posts.map((p) => p.url.split('/')[5])).toEqual(['SV-3952', 'SV-3960']);
  });

  it('an open group whose other member leaves on a refresh stays open, keeping what Ben typed', async () => {
    const resume = { action: 'resume', recommended: true, why: 'a worker finishes it once it has your answer', note: null, needs_text: true };
    const two = GROUP.slice(0, 2).map((m) => ({ ...m, actions: [resume, notNow] }));
    const s = server(listOf([...two, ...ITEMS.slice(0, 2)]));
    window.innerWidth = 1440;
    const { rerender } = render(<Inbox get={s.get} snapshot={snapshot()} />);
    await waitFor(() => expect(document.querySelector('[data-skeleton]')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: /^Apply to all 2: / }));
    fireEvent.click(within(detail()).getByRole('radio', { name: /^resume/ }));
    const typed = 'Post the review, then merge.';
    fireEvent.change(within(detail()).getByRole('textbox'), { target: { value: typed } });
    const was = [detail().querySelector('header'), document.getElementById('group-members')];
    s.list = listOf([two[0], ...ITEMS.slice(0, 2)]);
    rerender(<Inbox get={s.get} snapshot={snapshot({ needs_you: { count: 3 } })} />);
    await waitFor(() => expect(s.calls.length).toBe(2));
    await waitFor(() => expect(within(detail()).getAllByRole('checkbox').map((b) => b.getAttribute('aria-label'))).toEqual(['Include SV-3952']));
    // Drawn afresh, so nothing in it is seen to move (DS-1974).
    expect(was.map((el) => el.isConnected)).toEqual([false, false]);
    expect(detail().querySelector('[data-group-detail]')).toBeTruthy();
    expect(within(detail()).getByRole('textbox').value).toBe(typed);
  });

  it('AC4 while it runs the detail reads "Recording 4 of 9…" with ✓ or ✕ beside each member done so far', async () => {
    const s = server(listOf([...GROUP, ...ITEMS.slice(0, 2)]));
    const waiting = [];
    s.answerFor = () => new Promise((r) => waiting.push(r));
    const d = await openGroup(s);
    fireEvent.click(d.getByRole('radio', { name: /^done/ }));
    fireEvent.click(d.getByRole('button', { name: /^Record "done" for 9/ }));
    for (let n = 0; n < 3; n++) {
      await waitFor(() => expect(waiting.length).toBe(n + 1));
      // One at a time: the next record waits for this one to finish.
      expect(s.posts.length).toBe(n + 1);
      await act(async () => { waiting[n](json({ exit: 0, stdout: `recorded ${PRS[n]}\n`, stderr: '' })); });
    }
    await waitFor(() => expect(waiting.length).toBe(4));
    expect(d.getAllByText('Recording 4 of 9…').length).toBeGreaterThan(0);
    const marks = PRS.map((k) => detail().querySelector(`[data-member="studia-web:${k}:pr"] [aria-label]:not(input):not(button)`)?.textContent ?? '');
    expect(marks).toEqual(['✓', '✓', '✓', '', '', '', '', '', '']);
    // Esc while it runs leaves the group open.
    key('Escape');
    expect(detail().querySelector('[data-group-detail]')).toBeTruthy();
  });

  it('AC5 only the answers every member offers are shown, and drop is never one', async () => {
    const odd = member('SV-3970', 9, { actions: [{ action: 'done', recommended: true, why: 'the review is posted', note: null, needs_text: false },
      { action: 'requeue', recommended: false, why: null, note: null, needs_text: false }, { action: 'drop', recommended: false, why: null, note: null, needs_text: false }] });
    const s = server(listOf([...GROUP.slice(0, 2), odd, ...ITEMS.slice(0, 2)]));
    const d = await openGroup(s, 3);
    expect(d.getAllByRole('radio').map((r) => r.value)).toEqual(['done']);
  });

  it('a group apply waits a second after opening before ⏎ records', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const s = server(listOf([...GROUP.slice(0, 2), ...ITEMS.slice(0, 2)]));
      const d = await openGroup(s, 2);
      fireEvent.click(d.getByRole('radio', { name: /^done/ }));
      key('Enter');
      expect(s.posts).toEqual([]);
      expect(detail().querySelector('[data-hint]').textContent).toBe('Read the question first, then press ⏎.');
      later();
      key('Enter');
      await waitFor(() => expect(s.posts.length).toBe(2));
    } finally { vi.useRealTimers(); }
  });
});

describe('put off and taken back', () => {
  afterEach(() => { vi.useRealTimers(); });
  const SV3957 = item('SV-3957', 'studia-web', 2, { question: 'SV-3957 needs a lane' });

  it('a put-off needs-you keeps listing while tickets wait behind it keeps its row and its answers, through later reads', async () => {
    const s = await open({ list: listOf([SV3957, ...ITEMS.slice(0, 2)]) });
    const reply = 'studia-web SV-3957: put off (until its inputs change). It is still listed while 3 or more tickets wait behind it (4 do now).';
    s.answer = { exit: 0, stdout: `${reply}\n`, stderr: '' };
    fireEvent.click(row('SV-3957'));
    key('e');
    await waitFor(() => expect(document.querySelector('[data-toast]')).toBeTruthy());
    expect(row('SV-3957')).toBeTruthy();
    const note = detail().querySelector('[data-outcome="kept"]');
    expect(note.textContent).toBe(`Recorded, and still listed:${reply}`);
    const reads = s.calls.length;
    key('r');
    await waitFor(() => expect(s.calls.length).toBeGreaterThan(reads));
    expect(row('SV-3957')).toBeTruthy();
    expect([detail().querySelector('[data-recorded]'), within(detail()).getAllByRole('radio').some((r) => r.matches(':disabled'))]).toEqual([null, false]);
  });

  it('AC10 e puts SV-3957 off at once and the toast offers Undo (⌘Z) for 10 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = await open({ list: listOf([SV3957, ...ITEMS.slice(0, 2)]) });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    fireEvent.click(row('SV-3957'));
    key('e');
    await waitFor(() => expect(document.querySelector('[data-toast]')).toBeTruthy());
    expect(s.posts).toEqual([{ url: '/api/repos/acme__studia-web/tickets/SV-3957/record', body: { action: 'not-now', batch: 'studia-web' } }]);
    const toast = document.querySelector('[data-toast]');
    expect(toast.textContent).toContain('SV-3957 put off until the next check-in.');
    expect(within(toast).getByRole('button', { name: 'Undo (⌘Z)' })).toBeTruthy();
    expect(row('SV-3957')).toBeUndefined();
    expect(toast.querySelector('span[aria-hidden]').style.transitionDuration).toBe('10000ms');
    // The toast's own timer is the one 10 s long; when it fires, the toast goes. It is set in an
    // effect that can run after the toast is painted, so wait for it.
    const ends = await waitFor(() => {
      const e = timers.mock.calls.filter(([, ms]) => ms === 10_000);
      expect(e.length).toBeGreaterThan(0);
      return e;
    });
    timers.mockRestore();
    act(() => { ends.at(-1)[0](); });
    expect(document.querySelector('[data-toast]')).toBeNull();
  });

  it('AC11 ⌘Z while the toast shows asks SV-3957 again and it returns to the list', async () => {
    const s = await open({ list: listOf([SV3957, ...ITEMS.slice(0, 2)]) });
    fireEvent.click(row('SV-3957'));
    key('e');
    await waitFor(() => expect(document.querySelector('[data-toast]')).toBeTruthy());
    const reads = s.calls.length;
    act(() => { fireEvent.keyDown(window, { key: 'z', metaKey: true }); });
    await waitFor(() => expect(s.posts.at(-1)).toEqual({ url: '/api/repos/acme__studia-web/tickets/SV-3957/undo-not-now', body: {} }));
    await waitFor(() => expect(row('SV-3957')).toBeTruthy());
    expect(document.querySelector('[data-toast]')).toBeNull();
    expect(s.calls.length).toBeGreaterThan(reads);
  });

  it('an undo the server refuses says so in the toast', async () => {
    const s = await open({ list: listOf([SV3957]) });
    fireEvent.click(row('SV-3957'));
    key('e');
    await waitFor(() => expect(document.querySelector('[data-toast]')).toBeTruthy());
    s.answer = { error: { code: 'undo', message: 'studia-web SV-3957 has nothing put off in the last 2 minutes to take back.' } };
    s.status = 400;
    fireEvent.click(within(document.querySelector('[data-toast]')).getByRole('button', { name: 'Undo (⌘Z)' }));
    await waitFor(() => expect(document.querySelector('[data-toast]').textContent).toBe("Desk couldn't take that back: studia-web SV-3957 has nothing put off in the last 2 minutes to take back."));
  });
});

describe('items that answer differently', () => {
  afterEach(() => { delete window.desk; });

  it('AC12 an answer to a live session\'s batch shows the MESSAGE to pass it, Copy message and that Desk can\'t send it', async () => {
    const SV3880 = item('SV-3880', 'studia-web', 18, { kind: 'worktree', actions: [{ action: 'start', recommended: true, why: 'in a fresh worktree', note: null, needs_text: false }, notNow] });
    const s = await open({ list: listOf([SV3880, ...ITEMS.slice(0, 2)]) });
    s.answer = { exit: 0, stdout: 'recorded studia-web SV-3880 start\nMESSAGE desk-autopilot-web: SV-3880 start\n', stderr: '' };
    fireEvent.click(row('SV-3880'));
    fireEvent.click(radio(/^start/));
    fireEvent.click(button(/^Start SV-3880/));
    const m = await waitFor(() => { const n = detail().querySelector('[data-message]'); expect(n).toBeTruthy(); return n; });
    expect(m.querySelector('p').textContent).toBe('A live Claude session runs this batch (desk-autopilot-web). Pass it this message:');
    expect(m.querySelector('pre').textContent).toBe('MESSAGE desk-autopilot-web: SV-3880 start');
    expect(within(m).getByText("Desk can't send to a session directly yet.")).toBeTruthy();
    fireEvent.click(within(m).getByRole('button', { name: 'Copy message' }));
    expect(clip).toHaveBeenCalledWith('MESSAGE desk-autopilot-web: SV-3880 start');
    expect(detail().querySelector('[data-record-line]').textContent).toBe('recorded studia-web SV-3880 start');
  });

  it('a PR with open feedback keeps the recommended fix though its question ends in the merge, and reply and hand record', async () => {
    const act = (action, more = {}) => ({ action, recommended: false, why: null, note: null, needs_text: false, ...more });
    const fb = item('SV-3955', 'studia-web', 12.8, { kind: 'pr', pr: 3085,
      question: 'PR #3085 still has review feedback open. Send it to a worker to fix; then merge it on GitHub once its checks are green.',
      actions: [act('fix', { recommended: true, why: 'a worker can change the code' }), act('reply', { needs_text: true }), act('hand carol'), act('done'), notNow] });
    const s = await open({ list: listOf([fb, ...ITEMS.slice(0, 2)]) });
    fireEvent.click(row('SV-3955'));
    const cards = within(detail()).getAllByRole('radio').map((r) => r.closest('label').querySelector('span').textContent.replace(/\d$/, ''));
    expect(cards).toEqual(['fixRecommended', 'reply', 'hand carol', 'done', 'not-now']);
    key('2');
    expect(detail().textContent).toContain('What should the reply say?');
    key('3');
    expect(detail().querySelector('[data-runs]').textContent).toBe('Runs: node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3955 hand carol');
    expect(s.posts).toEqual([]);
  });

  it('AC13 a PR merge hold offers Open PR to merge (Recommended), which opens the PR, then done: I merged it', async () => {
    const hold = item('SV-3954', 'studia-web', 12.8, { kind: 'pr', pr: 3084, question: '#3084 · only a person merges it: changes CI workflow (.github/workflows/tests.yml).',
      actions: [{ action: 'done', recommended: true, why: 'once it has merged', note: null, needs_text: false }, notNow] });
    const s = await open({ list: listOf([hold, ...ITEMS.slice(0, 2)]) });
    const openExternal = vi.fn();
    window.desk = { openExternal };
    fireEvent.click(row('SV-3954'));
    const cards = within(detail()).getAllByRole('radio').map((r) => r.closest('label'));
    expect(cards.map((c) => c.querySelector('span').textContent.replace(/\d$/, ''))).toEqual(['↗Open PR to mergeRecommended', 'done: I merged it', 'not-now']);
    expect(cards[0].textContent).toContain('Merge it on GitHub, then come back and choose "done". Desk checks the PR before it records.');
    key('1');
    fireEvent.click(button(/^Open #3084 on GitHub/));
    expect(openExternal).toHaveBeenCalledWith('https://github.com/acme/studia-web/pull/3084');
    expect(s.posts).toEqual([]);
    key('2');
    expect(detail().querySelector('[data-runs]').textContent).toBe('Runs: node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3954 done');
  });

  it('a merge hold whose clean review Codex never read offers no merge on GitHub', async () => {
    const hold = item('SV-3954', 'studia-web', 12.8, { kind: 'pr', pr: 3084, question: '#3084 · only a person merges it: changes CI workflow. Merge it once Codex has read its head (its clean review ran with no Codex seat).',
      actions: [{ action: 'done', recommended: true, why: 'once it has merged', note: null, needs_text: false }, notNow] });
    await open({ list: listOf([hold, ...ITEMS.slice(0, 2)]) });
    fireEvent.click(row('SV-3954'));
    expect(within(detail()).getAllByRole('radio').length).toBe(2);
    expect(detail().textContent).not.toContain('Open PR to merge');
  });

  it('AC14 a usage hold is the list\'s usage note, never a row', async () => {
    const usage = [{ batch: 'desk-skills', key: 'usage-limit', text: 'held on the weekly usage limit until Tue 24 Nov 08:00: nothing new starts. It carries on by itself once the limit lifts',
      resets_at: new Date(2026, 10, 24, 8, 0).toISOString() }];
    await open({ list: listOf(ITEMS.slice(0, 2), { usage }) });
    expect(rows().map((r) => r.dataset.item).sort()).toEqual(ITEMS.slice(0, 2).map((i) => i.id).sort());
    expect(row('usage-limit')).toBeUndefined();
  });

  it('AC15 an open item answered in Terminal reads as answered elsewhere at the next refresh, with its record line and Next item · j', async () => {
    const SV3952 = item('SV-3952', 'studia-web', 3, { kind: 'reviewer' });
    const s = await open({ list: listOf([SV3952, ...ITEMS.slice(0, 2)]) });
    fireEvent.click(row('SV-3952'));
    s.list = listOf(ITEMS.slice(0, 2), { recorded: [{ at: at(10, 11).toISOString(), batch: 'studia-web', key: 'SV-3952', action: 'done', line: 'recorded studia-web SV-3952 done' }] });
    key('r');
    const gone = await waitFor(() => { const n = detail().querySelector('[data-gone]'); expect(n).toBeTruthy(); return n; });
    expect(within(gone).getByText('SV-3952 was answered elsewhere at 10:11.')).toBeTruthy();
    expect(gone.querySelector('pre').textContent).toBe('recorded studia-web SV-3952 done');
    expect(within(gone).getByRole('button', { name: 'Next item (j)' }).getAttribute('title')).toBe('Next item · j');
    key('j');
    expect(screen.getByRole('article', { name: 'SV-3844 detail' })).toBeTruthy();
  });

  it('an item Desk recorded is not read as answered elsewhere when the refresh drops it', async () => {
    const s = await open();
    fireEvent.click(row('SV-4000'));
    fireEvent.click(radio(/not-now/));
    fireEvent.click(button(/^Put off/));
    await waitFor(() => expect(detail().querySelector('[data-recorded]')).toBeTruthy());
    s.list = listOf(ITEMS.filter((i) => i.key !== 'SV-4000'));
    key('r');
    await waitFor(() => expect(s.calls.length).toBe(2));
    expect([detail().querySelector('[data-gone]'), !!detail().querySelector('[data-recorded]')]).toEqual([null, true]);
  });

  it('an item Desk recorded that a later read lists again is asked again in the list', async () => {
    const s = await open();
    fireEvent.click(row('SV-4000'));
    fireEvent.click(radio(/not-now/));
    fireEvent.click(button(/^Put off/));
    await waitFor(() => expect(row('SV-4000')).toBeUndefined());
    // Still listed by the read straight after: hidden until needs-you drops it.
    key('r');
    await waitFor(() => expect(s.calls.length).toBe(2));
    expect(row('SV-4000')).toBeUndefined();
    s.list = listOf(ITEMS.filter((i) => i.key !== 'SV-4000'));
    key('r');
    await waitFor(() => expect(s.calls.length).toBe(3));
    s.list = listOf(ITEMS);
    key('r');
    await waitFor(() => expect(row('SV-4000')).toBeTruthy());
  });

  it('a record older than the last read that listed the item is not credited as its answer', async () => {
    const SV3952 = item('SV-3952', 'studia-web', 3, { kind: 'reviewer' });
    const s = await open({ list: listOf([SV3952, ...ITEMS.slice(0, 2)]) });
    fireEvent.click(row('SV-3952'));
    s.list = listOf(ITEMS.slice(0, 2), { generated_at: at(10, 12).toISOString(),
      recorded: [{ at: at(9, 40).toISOString(), batch: 'studia-web', key: 'SV-3952', action: 'not-now', line: 'studia-web SV-3952: put off' }] });
    key('r');
    const gone = await waitFor(() => { const n = detail().querySelector('[data-gone]'); expect(n).toBeTruthy(); return n; });
    expect(within(gone).getByText('SV-3952 left the list at 10:12.')).toBeTruthy();
    expect(gone.querySelector('pre')).toBeNull();
  });

  it('AC16 every needs-you kind offers its own actions, each Runs: line naming desk\'s own command', async () => {
    const ACTIONS = { parked: ['resume', 'not-now'], session: ['resume', 'not-now'], spine: ['answer', 'not-now'], plan: ['approve', 'reject'], triage: ['answer', 'not-now'],
      held: ['start', 'not-now'], stopped: ['requeue', 'drop'], handoff: ['requeue', 'not-now'], pr: ['done', 'not-now'], worktree: ['start', 'drop'], 'base-push': ['approve', 'not-now'],
      config: ['done', 'not-now'], templates: ['done', 'not-now'], unset: ['done', 'not-now'], reviewer: ['done', 'not-now'], step: ['done', 'not-now'], lever: ['keep', 'drop'],
      // The kinds needs-you emits beyond the tips, each with its constructor's actions (a session ask's are its own choices).
      artifacts: ['done', 'not-now'], 'plan-first': ['open', 'not-now'], follow: ['done', 'not-now'], 'base-red': ['done', 'not-now'], 'base-no-ci': ['done', 'not-now'], 'repair-wait': ['done', 'not-now'], 'offline-runner': ['done', 'not-now'], duplicate: ['drop', 'not-now'],
      'browser-signin': ['done', 'not-now'], 'upload-page': ['done', 'not-now'], 'upload-fault': ['done', 'not-now'], 'lease-trial': ['done', 'not-now'], 'macos-wait': ['done', 'not-now'], ask: ['Plan2', 'A', 'done', 'not-now'],
      proposal: ['promote', 'reject', 'not-now'], 'ci-red': ['done', 'not-now'], ticketless: ['done', 'not-now'], 'cloud-archive': ['done', 'not-now'], routed: ['done', 'not-now'], stalled: ['done', 'not-now'],
      'subscription-off': ['done', 'not-now'], 'base-sync': ['done', 'not-now'], 'base-fix-start': ['done', 'not-now'], 'login-trust': ['done', 'not-now'], 'login-owner': ['done', 'not-now'], 'codex-stop': ['done', 'not-now'], 'triage-route': ['done', 'not-now'], 'admission-pairs': ['done', 'not-now'], 'route-hold': ['done', 'not-now'],
      'person-use-hold': ['done', 'not-now'], 'dead-root': ['done', 'not-now'], promote: ['go', 'not-now'], 'promotion-refused': ['done', 'not-now'],
      'approve-batch': ['approve'], 'others-prs': ['done', 'not-now'], unadmitted: ['drop', 'not-now'], 'repo-stalled': ['done', 'not-now'] };
    // Every kind needs-you.mjs, needs-you-logins.mjs, needs-you-uploads.mjs and desk-q-owner.mjs set, as a literal or through
    // its named constant, has a fixture here, except a usage hold's: the list carries it as a `usage` note, never an item.
    // Vitest runs in desk/ui, and jsdom's import.meta.url is not a file URL.
    const src = ['needs-you.mjs', 'needs-you-logins.mjs', 'needs-you-uploads.mjs', 'desk-q-owner.mjs'].map((f) => readFileSync(`${process.cwd()}/../bin/${f}`, 'utf8')).join('\n');
    const named = Object.fromEntries([...src.matchAll(/^(?:export )?const ([A-Z_]+) = '([a-z-]+)';/gm)].map((m) => [m[1], m[2]]));
    const emitted = new Set([...src.matchAll(/\bkind: (?:'([a-z-]+)'|([A-Z_]+)\b)/g)].map((m) => m[1] ?? named[m[2]]).filter(Boolean));
    expect(emitted.size).toBeGreaterThan(25);
    expect([...emitted].filter((k) => !(k in ACTIONS) && k !== 'usage')).toEqual([]);
    expect(Object.keys(KIND_TIPS).filter((k) => !(k in ACTIONS))).toEqual([]);
    const fixtures = Object.entries(ACTIONS).map(([kind, acts], n) => item(kind === 'step' ? 'step:DS-9:2' : `K-${n + 1}`, 'studia-web', n + 1,
      { kind, id: `studia-web:${kind}:${kind}`, ...(kind === 'step' ? { ticket: null } : {}),
        actions: acts.map((a) => ({ action: a, recommended: false, why: null, note: null, needs_text: ['resume', 'answer'].includes(a) })) }));
    await open({ list: listOf(fixtures) });
    for (const f of fixtures) {
      fireEvent.click(rows().find((r) => r.dataset.item === f.id));
      const cards = within(detail()).getAllByRole('radio');
      expect(cards.map((r) => r.value)).toEqual(f.actions.map((a) => a.action));
      for (const r of cards) {
        fireEvent.click(r);
        const a = r.value;
        const field = within(detail()).queryByRole('textbox');
        if (field) fireEvent.change(field, { target: { value: 'go on' } });
        expect(detail().querySelector('[data-runs]').textContent).toBe(`Runs: node ~/.claude/desk/bin/needs-you.mjs record studia-web ${f.key} ${a}${field ? " 'go on'" : ''}`);
      }
    }
    // It opens every kind and chooses each of its answers, over a hundred renders: more than 5 s on a busy machine.
  }, 20_000);
});

// ---- A parked write approved as written, and a batch grant behind a typed confirmation
const GATE_TEXT = 'The fix is in PR #12.\nIt ships with the next release.';
const SV3844_GATE = item('SV-3844', 'studia-web', 2, { question: 'SV-3844 parked before posting to Jira: approve this exact text.',
  approve: { kind: 'jira-comment', target: 'SV-3844', body: GATE_TEXT } });
const SV3901 = item('base-push', 'studia-web', 6, { id: 'studia-web:base-push:base-push', kind: 'base-push', ticket: null,
  question: 'epic/SV-3890 is behind main, and config §3 batch-base-push is "ask", so no pass merges main into it: approve it once for this batch',
  actions: [{ action: 'approve', recommended: true, why: 'it is only code: the next pass merges main into epic/SV-3890 and pushes it', note: null, needs_text: false, confirm: 'typed' }, notNow] });
const green = (n) => item(`SV-${3950 + n}`, 'studia-web', 10 - n, { kind: 'pr', id: `studia-web:SV-${3950 + n}:pr`, pr: 3110 + n, cause: 'acme__studia-web:pr-green:',
  question: `#${3110 + n} has all 14 checks green, and desk may not merge in this repo. Merge it on GitHub; the ticket is then done.`,
  actions: [{ action: 'done', recommended: true, why: 'once it has merged', note: null, needs_text: false }, notNow] });
const GREENS = Array.from({ length: 9 }, (_, n) => green(n));
const dialog = () => screen.queryByRole('dialog');

describe('approving a parked write', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(10, 14)); });
  afterEach(() => { vi.useRealTimers(); });
  // The lone item opens in the detail once the list has read; wait for its gate before pressing it.
  const openGate = async () => {
    const s = await open({ list: listOf([SV3844_GATE]) });
    await waitFor(() => expect(detail().querySelector('[data-gate]')).toBeTruthy());
    return s;
  };

  it('AC1 the block shows verbatim in mono with Copy, the caption, Approve this Jira comment ⏎ and Answer instead…', async () => {
    await openGate();
    const gate = detail().querySelector('[data-gate]');
    expect([gate.querySelector('pre').textContent, gate.querySelector('pre').className.includes('font-mono')]).toEqual([GATE_TEXT, true]);
    expect(within(gate).getByRole('button', { name: 'Copy the exact text' })).toBeTruthy();
    expect(within(gate).getByText('This is the exact text that will be posted.')).toBeTruthy();
    const primary = button(/^Approve this Jira comment/);
    expect([primary.textContent, primary.className.includes('bg-primary')]).toEqual(['Approve this Jira comment⏎', true]);
    expect(button('Answer instead…').className).toContain('bg-background');
    expect(within(detail()).queryAllByRole('radio')).toEqual([]);
    fireEvent.click(button('Answer instead…'));
    expect(within(detail()).getAllByRole('radio').map((r) => r.value)).toEqual(['resume', 'not-now']);
  });

  it('AC2 Approve runs answer.mjs --approve for SV-3844, reads "Approving…", and locks the block and buttons until it exits', async () => {
    const s = await openGate();
    let exit;
    s.write = new Promise((r) => { exit = r; });
    fireEvent.click(button(/^Approve this Jira comment/));
    // The approval names the text by its SHA-256, so a write of any length fits the route's body cap.
    const digest = createHash('sha256').update(GATE_TEXT).digest('hex');
    await waitFor(() => expect(s.posts).toEqual([{ url: '/api/repos/acme__studia-web/tickets/SV-3844/answer', body: { text: 'Approved. Post it exactly as shown.', approve: true, digest } }]));
    expect(detail().querySelector('[data-runs]').textContent).toBe("Runs: node ~/.claude/desk/bin/answer.mjs SV-3844 --approve 'Approved. Post it exactly as shown.'");
    expect(button(/Approving…/).disabled).toBe(true);
    expect([button('Copy the exact text').disabled, button('Answer instead…').disabled]).toEqual([true, true]);
    await act(async () => { exit(json({ exit: 0, stdout: 'SV-3844: answer recorded\n', stderr: '' })); });
  });

  it('AC3 exit 0 reads "✓ Approved at 10:14. The worker posts exactly this text at its next pass." and the block stays, read only', async () => {
    const s = await open({ list: listOf([SV3844_GATE, ...ITEMS.slice(1, 2)]) });
    const stillParked = 'SV-3844: answer recorded in its briefing. It is STILL PARKED — the orchestrator decides whether it resumes.';
    s.answer = { exit: 0, stdout: `${stillParked}\n`, stderr: '' };
    fireEvent.click(row('SV-3844'));
    fireEvent.click(button(/^Approve this Jira comment/));
    const done = await waitFor(() => { const n = detail().querySelector('[data-approved] [role="status"]'); expect(n).toBeTruthy(); return n; });
    expect(done.textContent).toBe('✓Approved at 10:14. The worker posts exactly this text at its next pass.');
    // answer.mjs's own line says the ticket stays parked: it shows as written, under the status.
    expect(detail().querySelector('[data-approved] [data-record-line]').textContent).toBe(stillParked);
    expect(detail().querySelector('[data-gate] pre').textContent).toBe(GATE_TEXT);
    expect([within(detail()).queryByRole('button', { name: /^Approve this/ }), within(detail()).queryByRole('button', { name: 'Answer instead…' })]).toEqual([null, null]);
  });

  it('AC4 exit 11 shows the stdout as written in an alert, the block stays, and Choose another answer focuses the options', async () => {
    const s = await openGate();
    const refusal = "SV-3844's park changed at 10:13: its worker rewrote the comment. Read the new text, then approve it.";
    s.answer = { exit: 11, stdout: `${refusal}\n`, stderr: '' };
    s.status = 409;
    fireEvent.click(button(/^Approve this Jira comment/));
    const alert = await within(detail()).findByRole('alert');
    expect([alert.querySelector('pre').textContent, within(alert).getByText("Desk didn't record that. Nothing was posted.") != null]).toEqual([refusal, true]);
    expect(detail().querySelector('[data-gate] pre').textContent).toBe(GATE_TEXT);
    fireEvent.click(within(alert).getByRole('button', { name: 'Choose another answer' }));
    await waitFor(() => expect(document.activeElement).toBe(radio(/resume/)));
  });

  it('a text the park no longer holds is refused, and the list is read again so the new text shows', async () => {
    const s = await openGate();
    const rewritten = `${GATE_TEXT}\nOne more line the worker added.`;
    s.list = listOf([{ ...SV3844_GATE, approve: { ...SV3844_GATE.approve, body: rewritten } }]);
    s.answer = { error: { code: 'approve', message: "studia-web SV-3844's text awaiting approval changed since it was shown. Read the new text, then approve it." } };
    s.status = 409;
    const reads = s.calls.length;
    fireEvent.click(button(/^Approve this Jira comment/));
    await waitFor(() => expect(s.calls.length).toBe(reads + 1));
    expect(s.calls.at(-1)).toBe('/api/inbox?settle=0');
    await waitFor(() => expect(detail().querySelector('[data-gate] pre').textContent).toBe(rewritten));
  });
});

describe('a grant for a whole batch', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(10, 14)); });
  afterEach(() => { vi.useRealTimers(); });
  const grants = { 'studia-web': { merge: 'ask' } };
  const openGrant = async (more = {}) => {
    const s = await open({ list: listOf(GREENS, { grants, ...more }) });
    // Nine greens share one cause, so they fold into one group row: open it to reach SV-3950's own row.
    fireEvent.click(screen.getByRole('button', { name: /^Expand the group: / }));
    fireEvent.click(row('SV-3950'));
    fireEvent.click(radio(/^grant merging for this batch/));
    const b = button(/^Grant merging for this batch…/);
    b.focus();
    fireEvent.click(b);
    return { s, opener: b };
  };

  it('AC5 the base push SV-3901 runs needs-you\'s approve for its batch once studia-web is typed, under the same states', async () => {
    const s = await open({ list: listOf([SV3901, ...ITEMS.slice(1, 2)]) });
    fireEvent.click(row('base-push'));
    fireEvent.click(radio(/^approve for this batch/));
    expect(detail().querySelector('[data-runs]').textContent).toBe('Runs: node ~/.claude/desk/bin/needs-you.mjs record studia-web base-push approve');
    fireEvent.click(button(/^Approve for this batch…/));
    expect(within(dialog()).getByRole('heading').textContent).toBe("Let studia-web's batch push its base without asking?");
    fireEvent.change(within(dialog()).getByLabelText('Type studia-web to confirm'), { target: { value: 'studia-web' } });
    let exit;
    s.write = new Promise((r) => { exit = r; });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Approve for this batch' }));
    expect(s.posts).toEqual([{ url: '/api/repos/acme__studia-web/tickets/base-push/record', body: { action: 'approve', batch: 'studia-web', confirm: 'studia-web' } }]);
    expect([dialog(), button(/Approving…/).disabled]).toEqual([null, true]);
    const line = 'studia-web base-push: base sync approved for the batch (approved.base_push on its queue): the next pass merges the base up to date, and every later sync runs without asking.';
    await act(async () => { exit(json({ exit: 0, stdout: `${line}\n`, stderr: '' })); });
    const done = detail().querySelector('[data-approved]');
    expect([done.querySelector('[role="status"]').textContent, done.querySelector('[data-record-line]').textContent]).toEqual(['✓Approved at 10:14.', line]);
  });

  it('AC6 granting merging opens the dialog with its title, 9 PRs, the field, Keep asking each time focused and Grant for this batch off', async () => {
    await openGrant();
    const d = dialog();
    expect([d.getAttribute('aria-modal'), within(d).getByRole('heading').textContent]).toEqual(['true', "Let desk merge every green PR in studia-web's batch?"]);
    expect(within(d).getByText('9 PRs now, and any that turn green later in this batch.')).toBeTruthy();
    expect(within(d).getByLabelText('Type studia-web to confirm').value).toBe('');
    expect(document.activeElement).toBe(within(d).getByRole('button', { name: 'Keep asking each time' }));
    expect(within(d).getByRole('button', { name: 'Grant for this batch' }).disabled).toBe(true);
  });

  it('a green PR in a batch whose merge no grant would allow offers no grant', async () => {
    await open({ list: listOf(GREENS, { grants: { 'studia-web': { merge: 'off' } } }) });
    fireEvent.click(screen.getByRole('button', { name: /^Expand the group: / }));
    fireEvent.click(row('SV-3950'));
    expect(within(detail()).queryByRole('radio', { name: /^grant merging/ })).toBeNull();
  });

  it('AC7 Grant for this batch is enabled only once studia-web is typed exactly', async () => {
    await openGrant();
    const field = within(dialog()).getByLabelText('Type studia-web to confirm');
    const go = () => within(dialog()).getByRole('button', { name: 'Grant for this batch' }).disabled;
    fireEvent.change(field, { target: { value: 'studia-we' } });
    expect(go()).toBe(true);
    fireEvent.change(field, { target: { value: 'Studia-web' } });
    expect(go()).toBe(true);
    fireEvent.change(field, { target: { value: 'studia-web' } });
    expect(go()).toBe(false);
  });

  it('AC8 Grant for this batch runs queue.mjs set-batch approved.merge for studia-web\'s batch and shows its output as written', async () => {
    const { s } = await openGrant();
    s.answer = { exit: 0, stdout: 'batch: approved.merge=true\n', stderr: '' };
    fireEvent.change(within(dialog()).getByLabelText('Type studia-web to confirm'), { target: { value: 'studia-web' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Grant for this batch' }));
    expect(s.posts).toEqual([{ url: '/api/repos/acme__studia-web/batch/approve', body: { grant: 'merge', confirm: 'studia-web', batch: 'studia-web' } }]);
    const done = await waitFor(() => { const n = detail().querySelector('[data-granted]'); expect(n).toBeTruthy(); return n; });
    expect([done.querySelector('span').textContent, done.querySelector('pre').textContent]).toEqual(["✓Merging granted for studia-web's batch at 10:14.", 'batch: approved.merge=true']);
    expect(row('SV-3950')).toBeTruthy();
  });

  it('a grant the server refuses shows its message in the alert', async () => {
    const { s } = await openGrant();
    s.answer = { error: { code: 'confirm', message: 'Type studia-web exactly to confirm. Nothing ran.' } };
    s.status = 400;
    fireEvent.change(within(dialog()).getByLabelText('Type studia-web to confirm'), { target: { value: 'studia-web' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Grant for this batch' }));
    const alert = await within(detail()).findByRole('alert');
    expect(alert.querySelector('pre').textContent).toBe('Type studia-web exactly to confirm. Nothing ran.');
  });

  it('AC10 Esc or Keep asking each time closes the dialog, runs nothing and gives the focus back to the control that opened it', async () => {
    const { s, opener } = await openGrant();
    fireEvent.change(within(dialog()).getByLabelText('Type studia-web to confirm'), { target: { value: 'studia-web' } });
    fireEvent.keyDown(within(dialog()).getByLabelText('Type studia-web to confirm'), { key: 'Escape' });
    expect([dialog(), s.posts, document.activeElement === opener]).toEqual([null, [], true]);
    expect(screen.getByRole('article', { name: 'SV-3950 detail' })).toBeTruthy();
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Keep asking each time' }));
    expect([dialog(), s.posts, document.activeElement === opener]).toEqual([null, [], true]);
  });
});

describe('the Inbox\'s ways to other screens (DS-1044)', () => {
  const ROUTES = { inbox: Inbox, workers: () => null, decisions: () => null, conversations: () => null };
  const PLAN = { folder: '~/studia/studia-web/.worktrees/SV-3844', copy: false, parked: true, worker: false };
  // The Inbox's server, which also answers the Start sheet's read of where a conversation runs.
  const withPlan = (s) => (url, o) => {
    if (!url.startsWith('/api/sessions/start')) return s.get(url, o);
    s.starts = [...(s.starts ?? []), url];
    return Promise.resolve(json(PLAN));
  };
  const mount = ({ list = listOf(ITEMS), snap = snapshot(), path = '/inbox', routes = ROUTES } = {}) => {
    const s = server(list);
    const go = vi.fn();
    window.innerWidth = 1440;
    render(<Inbox get={withPlan(s)} snapshot={snap} go={go} path={path} routes={routes} />);
    return { s, go };
  };

  it('AC1 with nothing needing Ben, the empty state links See workers, which opens Workers', async () => {
    const { go } = mount({ list: listOf([]), snap: snapshot({ decisions: { count: 12 } }) });
    fireEvent.click(await screen.findByRole('button', { name: 'See workers' }));
    expect(go).toHaveBeenCalledWith('/workers');
  });

  it('AC2 with nothing needing Ben, the empty state links See decisions taken (12), which opens Decisions', async () => {
    const { go } = mount({ list: listOf([]), snap: snapshot({ decisions: { count: 12 } }) });
    fireEvent.click(await screen.findByRole('button', { name: 'See decisions taken (12)' }));
    expect(go).toHaveBeenCalledWith('/decisions');
  });

  it('DS-1879 AC2: back from Decisions gives focus to See decisions taken, whose count moved while away', async () => {
    const entry = { values: {} };
    const at = async (count) => {
      const s = server(listOf([]));
      render(<div><HistoryScreen entry={entry}><Inbox get={withPlan(s)} snapshot={snapshot({ decisions: { count } })} go={() => {}} path="/inbox" routes={ROUTES} /></HistoryScreen></div>);
      return screen.findByRole('button', { name: `See decisions taken (${count})` });
    };
    (await at(12)).focus();
    cleanup();
    const link = await at(15);
    await waitFor(() => expect(document.activeElement).toBe(link));
  });

  it('DS-1879 AC2: back gives focus to a repo\'s tab and the Decisions tab, whose counts moved while away', async () => {
    const more = structuredClone(ITEMS);
    more[0].actions.push({ action: 'override d-13', recommended: false, why: null, note: 'took "copy" on "Which text?"', needs_text: true });
    more.push(item('SV-4999', 'studia-web', 1));
    const tab = () => within(detail()).getByRole('tab', { name: /^Decisions/ });
    for (const find of [() => repoTab('studia-web'), tab]) {
      const entry = { values: {} };
      const at = async (items) => {
        client.clear();
        const s = server(listOf(items));
        window.innerWidth = 1440;
        render(<div><HistoryScreen entry={entry}><Inbox get={withPlan(s)} snapshot={snapshot()} go={() => {}} path="/inbox" routes={ROUTES} /></HistoryScreen></div>);
        await waitFor(() => expect(row('SV-3844')).toBeTruthy());
      };
      await at(ITEMS);
      fireEvent.click(row('SV-3844'));
      const words = find().textContent;
      act(() => find().focus());
      cleanup();
      await at(more);
      await waitFor(() => expect(document.activeElement).toBe(find()));
      expect(find().textContent).not.toBe(words);
      cleanup();
    }
  });

  it('the empty state draws neither link until Workers and Decisions exist', async () => {
    mount({ list: listOf([]), routes: {} });
    await screen.findByRole('heading', { name: 'Nothing needs you' });
    expect(document.querySelector('[data-empty-links]')).toBeNull();
  });

  it("the detail's ticket key opens its page in Desk on a plain click, once the ticket page exists", async () => {
    const { go } = mount({ routes: { ...ROUTES, ticket: () => null } });
    await waitFor(() => expect(row('SV-3844')).toBeTruthy());
    fireEvent.click(row('SV-3844'));
    fireEvent.click(within(detail().querySelector('header')).getByRole('link', { name: 'SV-3844' }));
    expect(go).toHaveBeenCalledWith('/t/studia-web/SV-3844');
    cleanup();
    mount();
    await waitFor(() => expect(row('SV-3844')).toBeTruthy());
    fireEvent.click(row('SV-3844'));
    expect(within(detail().querySelector('header')).getByRole('link', { name: 'SV-3844' }).title).toBe('⌘-click to open SV-3844 in Jira');
  });

  it('AC3 /inbox/repo/desk-skills opens the Inbox filtered to desk-skills, then the route goes back to the Inbox', async () => {
    const { go } = mount({ path: '/inbox/repo/desk-skills' });
    await waitFor(() => expect(rows().length).toBe(1));
    expect(row('DS-651')).toBeTruthy();
    expect(repoTab('desk-skills').getAttribute('aria-current')).toBe('true');
    expect(go).toHaveBeenCalledWith('/inbox', { replace: true });
  });

  it('AC5 o on SV-3844\'s detail opens the Start sheet in a side panel, and the item\'s question stays visible', async () => {
    const { s } = mount();
    await waitFor(() => expect(row('SV-3844')).toBeTruthy());
    fireEvent.click(row('SV-3844'));
    key('o');
    const panel = document.querySelector('[data-start-panel]');
    // The panel reads its terminals (DS-749) before it shows the sheet.
    expect(await within(panel).findByRole('heading', { name: 'Start a conversation about SV-3844' })).toBeTruthy();
    expect(detail().querySelector('[data-question]').textContent).toBe(Q3844);
    await waitFor(() => expect(s.starts).toEqual(['/api/sessions/start?repo=acme__studia-web&ticket=SV-3844']));
    fireEvent.click(within(panel).getByRole('button', { name: 'Keep reading' }));
    expect(document.querySelector('[data-start-panel]')).toBeNull();
    expect(detail().querySelector('[data-question]').textContent).toBe(Q3844);
  });

  it('the detail\'s Open conversation opens the same sheet, and Esc closes it with the item still open', async () => {
    mount();
    await waitFor(() => expect(row('SV-3844')).toBeTruthy());
    fireEvent.click(row('SV-3844'));
    fireEvent.click(within(detail()).getByRole('button', { name: /^Open conversation/ }));
    expect(await screen.findByRole('heading', { name: 'Start a conversation about SV-3844' })).toBeTruthy();
    key('Escape');
    expect(document.querySelector('[data-start-panel]')).toBeNull();
    expect(screen.getByRole('article', { name: 'SV-3844 detail' })).toBeTruthy();
  });

  it('DS-1882 a card\'s own buttons open its conversation and Health, and neither is drawn without its screen', async () => {
    const { go } = mount({ routes: { ...ROUTES, health: () => null } });
    await waitFor(() => expect(row('SV-4000')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Health →: SV-4000' }));
    expect(go).toHaveBeenCalledWith('/health');
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation: SV-4000' }));
    expect(await screen.findByRole('heading', { name: 'Start a conversation about SV-4000' })).toBeTruthy();
    expect(screen.getByRole('article', { name: 'SV-4000 detail' })).toBeTruthy();
    cleanup();
    mount({ routes: {} });
    await waitFor(() => expect(row('SV-4000')).toBeTruthy());
    expect([screen.queryByRole('button', { name: /^Health/ }), screen.queryByRole('button', { name: /^Open conversation/ })]).toEqual([null, null]);
  });

  it('DS-1882 AC1 a conversation started from an item opens at a path that keeps the item', async () => {
    const s = server();
    const go = vi.fn();
    const get = (url, o) => (url === '/api/sessions' && o?.method === 'POST' ? Promise.resolve(json({ id: 'c1', state: 'waiting' }, 201)) : withPlan(s)(url, o));
    window.innerWidth = 1440;
    render(<Inbox get={get} snapshot={snapshot()} go={go} path="/inbox" routes={ROUTES} />);
    await waitFor(() => expect(row('SV-4000')).toBeTruthy());
    fireEvent.click(row('SV-4000'));
    key('o');
    const start = await screen.findByRole('button', { name: 'Start conversation' });
    await waitFor(() => expect(start.disabled).toBe(false));
    await act(async () => { fireEvent.click(start); });
    expect(go).toHaveBeenLastCalledWith(`/conversations/c1/from/${encodeURIComponent('studia-web:SV-4000:parked')}`);
    // And is kept, for when it is opened again from the Conversations list.
    expect(JSON.parse(localStorage.getItem('desk:conversation-items'))).toEqual([['c1', 'studia-web:SV-4000:parked']]);
  });

  it('o does nothing, and the detail draws no Open conversation, until Conversations exists', async () => {
    mount({ routes: {} });
    await waitFor(() => expect(row('SV-3844')).toBeTruthy());
    fireEvent.click(row('SV-3844'));
    key('o');
    expect(document.querySelector('[data-start-panel]')).toBeNull();
    expect(within(detail()).queryByRole('button', { name: /^Open conversation/ })).toBeNull();
  });
});

describe('DS-1882 AC2 while writes are off, no key sends what its button would not', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(10, 14)); });
  afterEach(() => { vi.useRealTimers(); delete window.desk; });
  const WHY = blockedIn('restarting');
  const openOff = async (items) => {
    const s = server(listOf(items));
    window.innerWidth = 1440;
    const ui = (why) => <Writes.Provider value={why}><Inbox get={s.get} snapshot={snapshot()} /></Writes.Provider>;
    const { rerender } = render(ui(WHY));
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    return { s, on: () => rerender(ui(null)) };
  };

  it('⏎ on a chosen answer sends nothing and says why, and sends it once writes are back', async () => {
    const { s, on } = await openOff(ITEMS);
    fireEvent.click(row('SV-4000'));
    key('2');
    later();
    key('Enter');
    expect([s.posts, detail().querySelector('[data-hint]').textContent, button(/^Put off/).disabled]).toEqual([[], WHY, true]);
    on();
    key('Enter');
    await waitFor(() => expect(s.posts.length).toBe(1));
  });

  it('⏎ approves no parked write', async () => {
    const { s } = await openOff([SV3844_GATE]);
    await waitFor(() => expect(detail()?.querySelector('[data-gate]')).toBeTruthy());
    later();
    key('Enter');
    expect([s.posts, button(/^Approve this Jira comment/).disabled]).toEqual([[], true]);
  });

  it('e puts nothing off, and says why', async () => {
    const { s } = await openOff(ITEMS);
    fireEvent.click(row('SV-4000'));
    await act(async () => { fireEvent.keyDown(window, { key: 'e' }); });
    expect([s.posts, detail().querySelector('[data-outcome="failed"] pre').textContent, !!row('SV-4000'), document.querySelector('[data-toast]')]).toEqual([[], WHY, true, null]);
  });

  it('⏎ in a typed confirmation already open grants nothing', async () => {
    const s = server(listOf([SV3901, ...ITEMS.slice(1, 2)]));
    window.innerWidth = 1440;
    const ui = (why) => <Writes.Provider value={why}><Inbox get={s.get} snapshot={snapshot()} /></Writes.Provider>;
    const { rerender } = render(ui(null));
    await waitFor(() => expect(row('base-push')).toBeTruthy());
    fireEvent.click(row('base-push'));
    fireEvent.click(radio(/^approve for this batch/));
    fireEvent.click(button(/^Approve for this batch…/));
    rerender(ui(WHY));
    const field = within(dialog()).getByLabelText('Type studia-web to confirm');
    fireEvent.change(field, { target: { value: 'studia-web' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect([s.posts, !!dialog()]).toEqual([[], true]);
  });

  it('opening a PR to merge, which writes nothing here, still works', async () => {
    const hold = item('SV-3954', 'studia-web', 12.8, { kind: 'pr', pr: 3084, question: '#3084 · only a person merges it.',
      actions: [{ action: 'done', recommended: true, why: null, note: null, needs_text: false }, notNow] });
    await openOff([hold, ...ITEMS.slice(0, 2)]);
    window.desk = { openExternal: vi.fn() };
    fireEvent.click(row('SV-3954'));
    key('1');
    later();
    key('Enter');
    expect(window.desk.openExternal).toHaveBeenCalledWith('https://github.com/acme/studia-web/pull/3084');
  });
});

describe('the Inbox served from a held list (DS-1727)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(10, 14)); });
  afterEach(() => { vi.useRealTimers(); });

  it('AC1 opened again, it draws the list it last read at once, with the time it was made, and reads it again behind it', async () => {
    const s = await open();
    cleanup();
    s.hold = new Promise(() => {}); // the read again has not answered
    render(<Inbox get={s.get} snapshot={snapshot()} />);
    expect(document.querySelector('[data-skeleton]')).toBeNull();
    expect(rows().length).toBe(25);
    // Seven minutes old at 10:14, past its freshness window: marked ◌ (DS-1732 AC5).
    expect(screen.getByText(/^◌ As of 10:07/)).toBeTruthy();
    expect(s.calls.length).toBe(2);
  });

  it('DS-1974 AC1 the stamp stands before the filters, which keep one width, and keeps focus on Check now as the list ages', async () => {
    vi.setSystemTime(at(10, 7));
    await open();
    const check = () => screen.getByRole('button', { name: 'Check now' });
    const was = check(), kind = screen.getByLabelText('Kind');
    expect(was.compareDocumentPosition(kind) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(kind.className).toContain('w-44');
    act(() => was.focus());
    vi.setSystemTime(at(10, 9));
    await waitFor(() => expect(screen.getByText(/^◌ As of 10:07/)).toBeTruthy(), { timeout: 3000 });
    expect([was.isConnected, document.activeElement]).toEqual([false, check()]);
  });

  it('AC3 a refresh never moves a row under the pointer, and the new order shows once the pointer leaves', async () => {
    const s = server();
    const { rerender } = render(<Inbox get={s.get} snapshot={snapshot()} />);
    await waitFor(() => expect(rows().length).toBe(25));
    const drawn = rows().map((r) => r.dataset.item);
    fireEvent.mouseEnter(screen.getByRole('list', { name: 'Needs you' }));
    s.list = listOf([...ITEMS].reverse(), { generated_at: at(10, 9).toISOString() });
    rerender(<Inbox get={s.get} snapshot={snapshot({ inbox: { at: at(10, 9).toISOString(), count: 25, needs_you: 25 } })} />);
    await waitFor(() => expect(screen.getByText(/^◌ As of 10:09/)).toBeTruthy());
    expect(rows().map((r) => r.dataset.item)).toEqual(drawn);
    fireEvent.mouseLeave(screen.getByRole('list', { name: 'Needs you' }));
    expect(rows().map((r) => r.dataset.item)).toEqual([...drawn].reverse());
  });

  it('AC6 an answer to an item settled elsewhere reads as a confirmation, not an error, and the row leaves', async () => {
    const s = await open();
    s.answer = { exit: 0, stdout: 'studia-web SV-3844 was already settled elsewhere, so nothing was recorded.\n', stderr: '', already: 'settled' };
    await sendResume(s);
    const done = await waitFor(() => { const d = detail().querySelector('[data-settled]'); expect(d).toBeTruthy(); return d; });
    expect(within(done).getByRole('status').textContent).toBe('✓SV-3844 was already settled elsewhere, so there was nothing to record.');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(row('SV-3844')).toBeUndefined();
  });

  it('AC6 e on an item settled elsewhere says so, with nothing to take back', async () => {
    const s = await open();
    s.answer = { exit: 0, stdout: 'studia-web SV-3844 was already settled elsewhere, so nothing was recorded.\n', stderr: '', already: 'settled' };
    fireEvent.click(row('SV-3844'));
    key('e');
    const toast = await waitFor(() => { const x = document.querySelector('[data-toast]'); expect(x).toBeTruthy(); return x; });
    expect(toast.textContent).toContain('SV-3844 was already settled elsewhere, so there was nothing to put off.');
    expect(within(toast).queryByRole('button', { name: 'Undo (⌘Z)' })).toBeNull();
  });

  it('AC7 an answer that fails once Ben has moved on is a notice with Review, and the item is not put back under the cursor', async () => {
    const s = await open();
    let exit;
    s.write = new Promise((r) => { exit = r; });
    await sendResume(s);
    fireEvent.click(row('DS-651'));
    await act(async () => { exit(json({ exit: 1, stdout: '', stderr: 'needs-you: the queue is locked' }, 500)); });
    expect(row('DS-651').getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('article', { name: 'DS-651 detail' })).toBeTruthy();
    const notice = document.querySelector('[data-late-failure]');
    expect([notice.getAttribute('role'), notice.textContent]).toEqual(['status', "×1 answer didn't go through ·Review"]);
    fireEvent.click(within(notice).getByRole('button', { name: 'Review' }));
    expect(row('SV-3844').getAttribute('aria-current')).toBe('true');
    expect(detail().querySelector('[data-outcome="failed"]')).toBeTruthy();
    expect(document.querySelector('[data-late-failure]')).toBeNull();
  });

  it('AC7 a failure that comes back while its item is still open shows only in the detail', async () => {
    const s = await open();
    s.answer = { exit: 1, stdout: '', stderr: 'boom' };
    s.status = 500;
    await sendResume(s);
    await waitFor(() => expect(detail().querySelector('[data-outcome="failed"]')).toBeTruthy());
    fireEvent.click(row('DS-651'));
    expect(document.querySelector('[data-late-failure]')).toBeNull();
  });
});
