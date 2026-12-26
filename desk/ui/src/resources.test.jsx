import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRead } from './connection.jsx';
import { Frame } from './frame.jsx';
import { HistoryScreen } from './history.jsx';
import { Queue } from './queue.jsx';
import { Repos } from './repos.jsx';
import { CAP_BYTES, client, FORMAT, FRESH_MS, idbStore, KEPT_HEADER, newClient, oldestShown, overCap, readUrl, remember, rememberAnswer, restoreSaved, restoreSavedKeys, savedBody, saves, SNAPSHOT_KEY } from './resources.js';
import { json, memoryStore } from './test-server.js';
import { TicketPage } from './ticket.jsx';
import { Tray } from './tray.jsx';

const MIN = 60_000;
const answer = (body, at = 1) => ({ ok: true, body, at });
const keyOf = (url) => JSON.stringify([url]);
const never = () => new Promise(() => {});

// A window that read each [url, body, minutes ago] and saved them: the store it left.
async function savedBy(reads, opts = {}) {
  const store = memoryStore();
  const c = newClient();
  const p = await restoreSaved({ c, store, writeMs: 0, ...opts });
  for (const [url, body, ago = 0] of reads) c.setQueryData([url], typeof body === 'object' && body?.ok !== undefined ? body : answer(body), { updatedAt: Date.now() - ago * MIN });
  await p.flush();
  p.stop();
  return store;
}
// This window, started on `store`.
async function startOn(store) {
  const p = await restoreSaved({ c: client, store, writeMs: 0, waitMs: 1000 });
  stops.push(p);
  return p;
}
const stops = [];
afterEach(() => { cleanup(); for (const p of stops.splice(0)) p.stop(); });

describe('the saved copy', () => {
  it('saves only the allow-listed reads: never a log, a conversation or a terminal, and never a refusal', async () => {
    const store = await savedBy([
      ['/api/health', { checks: [] }],
      ['/api/repos/acme__web/tickets/SV-1/pr', { number: 4 }],
      ['/api/repos/acme__web/tickets/SV-1/pr/jobs/77/log', { text: 'log' }],
      ['/api/sessions', [{ id: 'c1' }]],
      ['/api/terminals', []],
      ['/api/decisions', { ok: false, at: 1, error: 'no', code: null }],
    ]);
    expect([...store.s.keys()].sort()).toEqual([keyOf('/api/health'), keyOf('/api/repos/acme__web/tickets/SV-1/pr')].sort());
    expect(saves('/api/repos/acme__web/tickets/SV-1/pr/jobs/77/log')).toBe(false);
    expect(saves('/api/costs/callers?days=7')).toBe(false);
    expect(saves('/api/costs?days=7')).toBe(true);
    // Settings' repo list, so a cold Settings draws its rows on the first frame.
    expect(saves('/api/settings/repos')).toBe(true);
    expect(saves('/api/settings/repos/acme__web')).toBe(false);
  });

  it('drops the oldest saved reads once the copy passes its cap, so the total stays at or under it', async () => {
    expect(CAP_BYTES).toBe(10 * 1024 * 1024);
    expect(overCap([{ hash: 'a', at: 1, size: 6 }, { hash: 'b', at: 3, size: 5 }, { hash: 'c', at: 2, size: 4 }], 10)).toEqual(['a']);
    // An older read that would still fit goes too: a newer one is never dropped while an older one stays.
    expect(overCap([{ hash: 'a', at: 3, size: 2 }, { hash: 'b', at: 2, size: 9 }, { hash: 'c', at: 1, size: 1 }], 10)).toEqual(['b', 'c']);
    // Each saved read is its 1000-byte body and a few hundred bytes of TanStack's state: two fit, three do not.
    const pad = 'x'.repeat(1000);
    const store = await savedBy([['/api/repos/one', { pad }, 30], ['/api/repos/two', { pad }, 20], ['/api/repos/three', { pad }, 10]], { cap: 3200 });
    expect([...store.s.keys()].sort()).toEqual([keyOf('/api/repos/three'), keyOf('/api/repos/two')]);
    const total = [...store.s.values()].reduce((n, j) => n + new TextEncoder().encode(j).length, 0);
    expect(total).toBeLessThanOrEqual(3200);
  });

  it('a read saved by an earlier build of the app restores in a later one: the copy is versioned by data format', async () => {
    const store = await savedBy([['/api/health', { checks: ['ok'] }]]);
    const later = newClient();
    const p = await restoreSaved({ c: later, store, writeMs: 0, waitMs: 1000 });
    p.stop();
    expect(later.getQueryData(['/api/health'])).toMatchObject({ ok: true, body: { checks: ['ok'] }, at: 0, saved: true });
    const opened = [];
    const idb = { open: (name) => { opened.push(name); const req = {}; queueMicrotask(() => req.onerror?.()); return req; } };
    await idbStore(undefined, idb).all().catch(() => {});
    expect(opened).toEqual([`desk-resources-v${FORMAT}`]);
  });

  it('restores selected history reads from disk without replacing newer memory', async () => {
    const store = await savedBy([
      ['/api/repos/old', { rows: ['disk'] }],
      ['/api/repos/new', { rows: ['disk'] }],
    ]);
    const c = newClient();
    c.setQueryData(['/api/repos/new'], answer({ rows: ['memory'] }), { updatedAt: Date.now() + 1000 });
    await restoreSavedKeys([['/api/repos/old'], ['/api/repos/new']], { c, store });
    expect(savedBody('/api/repos/old', c)).toEqual({ rows: ['disk'] });
    expect(savedBody('/api/repos/new', c)).toEqual({ rows: ['memory'] });
  });

  it('an older history answer never overwrites a newer saved answer', async () => {
    const store = memoryStore(), c = newClient();
    const p = await restoreSaved({ c, store, writeMs: 0 });
    const now = Date.now();
    c.setQueryData(['/api/repos/a'], answer({ rows: ['new'] }), { updatedAt: now });
    c.setQueryData(['/api/repos/a'], answer({ rows: ['old'] }), { updatedAt: now - 1000 });
    c.setQueryData(['/api/repos/b'], answer({ rows: ['new'] }), { updatedAt: now });
    await p.flush();
    c.setQueryData(['/api/repos/b'], answer({ rows: ['old'] }), { updatedAt: now - 1000 });
    await p.flush();
    p.stop();
    const next = newClient();
    const q = await restoreSaved({ c: next, store, writeMs: 0, waitMs: 1000 });
    q.stop();
    expect(savedBody('/api/repos/a', next)).toEqual({ rows: ['new'] });
    expect(savedBody('/api/repos/b', next)).toEqual({ rows: ['new'] });
  });

  it('an evicted pending answer cannot overwrite another window’s newer answer', async () => {
    const base = memoryStore(), hash = keyOf('/api/repos/a');
    const put = vi.spyOn(base, 'put');
    let evict = true;
    const store = { ...base, meta: async () => evict ? (evict = false, [{ hash, at: 1, size: CAP_BYTES + 1 }]) : base.meta() };
    const first = newClient(), p = await restoreSaved({ c: first, store, writeMs: 0 });
    const now = Date.now();
    first.setQueryData(['/api/repos/a'], answer({ rows: ['old'] }), { updatedAt: now - 1000 });
    await p.flush();
    const second = newClient(), q = await restoreSaved({ c: second, store, writeMs: 0 });
    second.setQueryData(['/api/repos/a'], answer({ rows: ['new'] }), { updatedAt: now });
    await q.flush();
    put.mockClear();
    first.setQueryData(['/api/repos/b'], answer({ rows: ['unrelated'] }), { updatedAt: now });
    await p.flush();
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].map((row) => row.hash)).toEqual([keyOf('/api/repos/b')]);
    p.stop(); q.stop();
    const next = newClient();
    const r = await restoreSaved({ c: next, store, writeMs: 0, waitMs: 1000 });
    r.stop();
    expect(savedBody('/api/repos/a', next)).toEqual({ rows: ['new'] });
  });

  it('the last snapshot a window remembered is there in the next window, before the server answers or with it stopped', async () => {
    const store = memoryStore();
    const c = newClient();
    const p = await restoreSaved({ c, store, writeMs: 0 });
    remember(SNAPSHOT_KEY, { at: '2026-11-22T10:07:00.000Z', rev: 7 }, c);
    await p.flush();
    p.stop();
    const next = newClient();
    const q = await restoreSaved({ c: next, store, writeMs: 0, waitMs: 1000 });
    q.stop();
    expect(savedBody(SNAPSHOT_KEY, next)).toEqual({ at: '2026-11-22T10:07:00.000Z', rev: 7 });
  });

  it('an answer the window gave from its own kept copy, the server unreachable, is never saved as a read made now', async () => {
    const store = memoryStore();
    const c = newClient();
    const p = await restoreSaved({ c, store, writeMs: 0 });
    const kept = async () => new Response(JSON.stringify({ checks: [] }), { status: 200, headers: { 'Content-Type': 'application/json', [KEPT_HEADER]: '1' } });
    await c.fetchQuery({ queryKey: ['/api/health'], queryFn: () => readUrl(kept, '/api/health') });
    expect(c.getQueryData(['/api/health'])).toMatchObject({ ok: true, body: { checks: [] }, kept: true });
    await p.flush();
    expect(store.s.has(keyOf('/api/health'))).toBe(false);
    // The server's own answer is saved as before.
    await c.fetchQuery({ queryKey: ['/api/decisions'], queryFn: () => readUrl(async () => json({ items: [] }), '/api/decisions') });
    await p.flush();
    p.stop();
    expect(store.s.has(keyOf('/api/decisions'))).toBe(true);
  });

  it('a screen that reads for itself (Inbox, Workers) never saves a kept answer either', async () => {
    const store = memoryStore();
    const p = await startOn(store);
    rememberAnswer('/api/inbox', new Response('{}', { headers: { [KEPT_HEADER]: '1' } }), { items: [] });
    await p.flush();
    expect(store.s.has(keyOf('/api/inbox'))).toBe(false);
    rememberAnswer('/api/workers', json({}), { rows: [] });
    await p.flush();
    expect(store.s.has(keyOf('/api/workers'))).toBe(true);
  });

  it('a saved read shown past its freshness window is labelled with when it was read, until the server answers', async () => {
    const store = await savedBy([['/api/health', { checks: [] }, 5]]);
    await startOn(store);
    let reply;
    const get = vi.fn(() => new Promise((ok) => { reply = ok; }));
    function Health() { const r = useRead(get, '/api/health', 0); return <p data-health={r?.body ? 'yes' : 'no'} />; }
    render(<Health />);
    expect(document.querySelector('[data-health]').dataset.health).toBe('yes');
    const at = oldestShown();
    expect(Date.now() - at).toBeGreaterThan(FRESH_MS);
    await act(async () => { reply(json({ checks: [] })); });
    await waitFor(() => expect(oldestShown()).toBeNull());
  });
});

// One of desk-q's home view rows (desk-q-model.mjs repoFigures).
const repoRow = (name, more = {}) => ({
  id: `acme__${name}`, slug: `acme__${name}`, name, error: null, live: true, last_pass_at: new Date().toISOString(), last_pass: '● supervisor · just now',
  running: 0, ready: 0, merging: 0, waiting: 0, needs_you: 0, put_off: 0, for_session: 0, done: 0,
  workers: { running: 0, allowed: 4, cap: 30, ready_no_place: 0 }, all_done_by: 'no date yet', wait_cause: null, batches: [],
  production_broken: [], jira_browse: null, supervisor_off: false, run_by: 'supervisor', no_slot_holders: [], ...more,
});
const HOME = { repos: [repoRow('desk-skills', { running: 2 }), repoRow('studia-web')], no_batch: [], not_set_up: [] };

describe('a cold window', () => {
  it('draws the Repos pane from the saved copy on its first frame while the server is slow, and takes the answer in place', async () => {
    const store = await savedBy([['/api/repos', HOME, 90]]);
    await startOn(store);
    let reply;
    const get = vi.fn((url) => (url === '/api/repos' ? new Promise((ok) => { reply = ok; }) : never()));
    render(<Repos path="/repos" go={vi.fn()} snapshot={{ repos: HOME.repos }} get={get} />);
    expect(document.querySelector('[data-repo="acme__studia-web"]')).toBeTruthy();
    const kept = document.querySelector('[data-repo="acme__studia-web"]');
    await act(async () => { reply(json({ ...HOME, repos: [HOME.repos[0], repoRow('studia-web', { ready: 3 })] })); });
    await waitFor(() => expect(document.querySelector('[data-repo="acme__studia-web"]').children[3].textContent).toBe('3'));
    expect(document.querySelector('[data-repo="acme__studia-web"]')).toBe(kept);
  });

  it('two screens reading one path share one read', async () => {
    const get = vi.fn(async () => json({ checks: [] }));
    function Reader() { const r = useRead(get, '/api/health', 0); return <p>{r?.body ? 'read' : 'reading'}</p>; }
    render(<><Reader /><Reader /></>);
    await waitFor(() => expect(screen.getAllByText('read')).toHaveLength(2));
    expect(get).toHaveBeenCalledTimes(1);
  });
});

// One of queuePageJson's rows, and its page.
const qRow = (key, group, more = {}) => ({ key, group, state: group, pos: null, need: '', holders: [], behind: [], starts: '—', ships: '—', title: `${key} title`, lane: 'A', size: 'M', ...more });
const queue = (rows) => ({ v: 1, id: 'acme__desk-skills', slug: 'acme__desk-skills', name: 'desk-skills', repo: 'desk-skills', jira_browse: null, error: null,
  figures: { needs_you: 0, running: 0, ready: rows.length, merging: 0, waiting: 0, done: 0, workers: { running: 0, allowed: 4, cap: 30, ready_no_place: 0 } },
  passes: { live: true, last: new Date().toISOString(), run_by: 'supervisor', supervisor_off: false }, rows });
const ROWS = [qRow('DS-660', 'ready', { pos: 1 }), qRow('DS-661', 'ready', { pos: 2 })];

describe('a pane opened again', () => {
  it('draws the Queue as it was left, its rows and its view, on the first frame, and a read changes only the rows that changed', async () => {
    const first = vi.fn(async () => json(queue(ROWS)));
    render(<Queue path="/repos/acme__desk-skills" go={vi.fn()} snapshot={{ repos: [] }} get={first} />);
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    cleanup();
    let reply;
    const again = vi.fn((url) => new Promise((ok) => { if (url.startsWith('/api/repos/')) reply = ok; }));
    render(<Queue path="/repos/acme__desk-skills" go={vi.fn()} snapshot={{ repos: [] }} get={again} />);
    expect(screen.getByRole('heading', { name: 'desk-skills · Queue', level: 1 })).toBeTruthy();
    expect(document.querySelector('[data-board]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const kept = document.querySelector('[data-row="DS-660"]');
    await act(async () => { reply(json(queue([ROWS[0], qRow('DS-661', 'ready', { pos: 2, title: 'renamed' })]))); });
    await waitFor(() => expect(document.querySelector('[data-row="DS-661"]').textContent).toContain('renamed'));
    expect(document.querySelector('[data-row="DS-660"]')).toBe(kept);
  });

  it('keeps each visit\'s scroll position, including a return to the top', () => {
    const first = { values: {}, places: {} }, second = { values: {}, places: {} };
    const frame = (entry) => <Frame snapshot={null} live path="/repos" go={vi.fn()} routes={{}} title={null}><HistoryScreen entry={entry}><div style={{ height: 5000 }} /></HistoryScreen></Frame>;
    const { rerender, container } = render(frame(first));
    const scroller = () => container.querySelector('.overflow-auto');
    expect(scroller().scrollTop).toBe(0);
    rerender(frame(second));
    scroller().scrollTop = 420;
    fireEvent.scroll(scroller());
    rerender(frame(first));
    expect(scroller().scrollTop).toBe(0);
    rerender(frame(second));
    expect(scroller().scrollTop).toBe(420);
  });
});

describe('a pane whose path changes', () => {
  const SNAP = { at: new Date().toISOString(), repos: [{ id: 'acme__desk-skills', slug: 'acme__desk-skills', name: 'desk-skills' }] };
  // A ready ticket as the server's ticket read gives it.
  const ticket = (key) => ({
    key, repo: 'desk-skills', gh_repo: 'acme/desk-skills', jira_browse: null, state: 'ready', group: 'ready', type: 'Story', size: 'M', lane: 'A', pos: 1, places: 2,
    title: `${key} title`, stage: null, passes: { live: true, last: null, next: null, merges: true }, question: null, open_questions: 0, hold: null, behind: [], wait: null,
    collides: [], fix: null, stuck: null, failed_why: null, merged_at: null, pr: null, schedule: [], lane_reason: null, files: [], blocks: [], worker: null,
  });

  it('keeps the ticket it showed, inert, until the next ticket answers, never a blank pane', async () => {
    let reply;
    const get = vi.fn((url) => (url.endsWith('/DS-1') ? Promise.resolve(json(ticket('DS-1'))) : url.endsWith('/DS-2') ? new Promise((ok) => { reply = ok; }) : never()));
    const { rerender } = render(<TicketPage path="/t/desk-skills/DS-1" go={vi.fn()} snapshot={SNAP} get={get} />);
    await screen.findByText('DS-1 title');
    rerender(<TicketPage path="/t/desk-skills/DS-2" go={vi.fn()} snapshot={SNAP} get={get} />);
    expect(screen.getByText('DS-1 title')).toBeTruthy();
    expect(screen.queryByText(/Reading DS-2/)).toBeNull();
    expect(screen.getByText('DS-1 title').closest('[inert]')).toBeTruthy();
    await act(async () => { reply(json(ticket('DS-2'))); });
    await screen.findByText('DS-2 title');
    expect(screen.getByText('DS-2 title').closest('[inert]')).toBeNull();
  });

  it('keeps the Queue it showed, inert, until the next Queue answers', async () => {
    let reply;
    const get = vi.fn((url) => (url === '/api/repos/acme__desk-skills' ? Promise.resolve(json(queue(ROWS)))
      : new Promise((ok) => { reply = ok; })));
    const { rerender } = render(<Queue path="/repos/acme__desk-skills" go={vi.fn()} snapshot={{ repos: [] }} get={get} />);
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    rerender(<Queue path="/repos/acme__web" go={vi.fn()} snapshot={{ repos: [] }} get={get} />);
    expect(screen.getByRole('heading', { name: 'desk-skills · Queue', level: 1 }).closest('[inert]')).toBeTruthy();
    await act(async () => { reply(json({ ...queue(ROWS), id: 'acme__web', slug: 'acme__web', name: 'web', repo: 'web' })); });
    const h = await screen.findByRole('heading', { name: 'web · Queue', level: 1 });
    expect(h.closest('[inert]')).toBeNull();
  });
});

describe('the tray', () => {
  it('draws the count, the oldest and the top items from the saved copy on its first frame', async () => {
    const snapshot = { at: new Date().toISOString(), needs_you: { count: 2, oldest_at: new Date(Date.now() - 3 * 3600_000).toISOString() }, machine: null };
    const inbox = { count: 2, items: [{ id: 'a', key: 'DS-1', ticket: 'DS-1', question: 'Merge it?', repo: 'desk-skills' }, { id: 'b', key: 'DS-2', ticket: 'DS-2', question: 'Pick one', repo: 'desk-skills' }] };
    const store = await savedBy([['/api/snapshot', snapshot, 10], ['/api/inbox', inbox, 10]]);
    await startOn(store);
    render(<Tray desk={{}} get={never} online={() => true} />);
    expect(document.querySelector('[data-head]').textContent).toContain('2 need you');
    expect(document.querySelector('[data-head]').textContent).toContain('oldest');
    expect(document.querySelectorAll('[data-item]')).toHaveLength(2);
    expect(document.querySelector('[data-stamp]').textContent).toMatch(/^◌ As of /);
  });
});
