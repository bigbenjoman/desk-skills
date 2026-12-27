import { execFileSync } from 'node:child_process';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { HOVER_MS, PAGES_MAX, PRELOAD_HEADER, preloadPages, preloadPaths, preloading, readsOf, resetPreload, useHoverPreload, usePreload, useRowPages } from './preload.js';
import { client, FRESH_MS, INBOX_KEY } from './resources.js';
import { json, stubServer } from './test-server.js';
import { TicketPage } from './ticket.jsx';

const SNAP = { repos: [{ name: 'desk-skills', slug: 'acme__desk-skills', id: 'acme__desk-skills' }] };
const API = '/api/repos/acme__desk-skills/tickets/DS-1';
const PAGE = { key: 'DS-1', pr: { number: 7 } };
const PR = { pr: { number: 7 }, checks: [{ name: 'lint', status: 'passed', job_id: '11' }, { name: 'install', status: 'failed', job_id: '12' }] };
const LOG = { job: '12', lines: ['boom'] };

// A server that answers each url from `answers` (a body, or [status, body]) and records every read,
// its headers and whether its signal was aborted.
function server(answers) {
  const reads = [];
  const get = (url, opts = {}) => {
    const r = { url, headers: opts.headers ?? {}, priority: opts.priority, signal: opts.signal };
    reads.push(r);
    const a = answers[url];
    if (a === 'hang') return new Promise((_, fail) => opts.signal?.addEventListener('abort', () => fail(new Error('aborted'))));
    const [status, body] = Array.isArray(a) ? a : a === undefined ? [404, { error: { code: 'not_held' } }] : [200, a];
    return Promise.resolve(json(body, status));
  };
  return { get, reads, urls: () => reads.map((r) => r.url) };
}
const held = (url) => client.getQueryData([url])?.body ?? null;

afterEach(() => { cleanup(); client.clear(); resetPreload(); });

describe('readsOf: the reads a screen opens with', () => {
  it('a ticket page reads its page, then its PR, then each red check\'s log', () => {
    const [page] = readsOf('/t/desk-skills/DS-1', SNAP);
    expect(page.url).toBe(API);
    const [pr] = page.then(PAGE);
    expect(pr.url).toBe(`${API}/pr`);
    expect(pr.then(PR).map((r) => r.url)).toEqual([`${API}/pr/jobs/12/log`]);
    expect(page.then({ key: 'DS-1', pr: null })).toEqual([]);
  });
  it('a Queue reads its page, a notification\'s Inbox item the held list under the Inbox\'s key and its ticket', () => {
    expect(readsOf('/repos/acme__desk-skills', SNAP).map((r) => r.url)).toEqual(['/api/repos/acme__desk-skills']);
    const item = readsOf('/inbox/acme__desk-skills/DS-1/parked', SNAP);
    expect(item.map((r) => [r.url, r.key ?? null])).toEqual([['/api/inbox?settle=0', INBOX_KEY], [API, null]]);
  });
  it('any other screen, or a repo the snapshot lacks, reads nothing', () => {
    expect(readsOf('/costs', SNAP)).toEqual([]);
    expect(readsOf('/inbox/repo/desk-skills', SNAP)).toEqual([]);
    expect(readsOf('/t/nope/DS-1', SNAP)).toEqual([]);
  });
});

describe('preloadPaths', () => {
  it('AC3 reads a ticket\'s page, its PR and the failing job\'s log, each marked a preload at low priority, into the store', async () => {
    const s = server({ [API]: PAGE, [`${API}/pr`]: PR, [`${API}/pr/jobs/12/log`]: LOG });
    await preloadPaths(s.get, ['/t/desk-skills/DS-1'], SNAP, new AbortController().signal);
    expect(s.urls()).toEqual([API, `${API}/pr`, `${API}/pr/jobs/12/log`]);
    expect(s.reads.every((r) => r.headers[PRELOAD_HEADER] === '1' && r.priority === 'low')).toBe(true);
    expect([held(API), held(`${API}/pr`), held(`${API}/pr/jobs/12/log`)]).toEqual([PAGE, PR, LOG]);
  });
  it('reads nothing already held fresh, and keeps nothing the server does not hold', async () => {
    client.setQueryData([API], { ok: true, body: PAGE, at: 1 });
    const s = server({ [`${API}/pr`]: PR });
    await preloadPaths(s.get, ['/t/desk-skills/DS-1'], SNAP, new AbortController().signal);
    expect(s.urls()).toEqual([`${API}/pr`, `${API}/pr/jobs/12/log`]);
    expect(client.getQueryData([`${API}/pr/jobs/12/log`])).toBeUndefined();
  });
  it('AC4 a notification\'s Inbox item puts the held list where the Inbox reads it', async () => {
    const list = { items: [{ id: 'i1' }] };
    const s = server({ '/api/inbox?settle=0': list, [API]: { key: 'DS-1', pr: null } });
    await preloadPaths(s.get, ['/inbox/acme__desk-skills/DS-1/parked'], SNAP, new AbortController().signal);
    expect(held(INBOX_KEY)).toEqual(list);
  });
  it('AC8 once the server says preloading is off here, nothing more is read', async () => {
    const s = server({ [API]: [403, { error: { code: 'preload_off' } }] });
    await preloadPaths(s.get, ['/t/desk-skills/DS-1', '/repos/acme__desk-skills'], SNAP, new AbortController().signal);
    expect([s.urls(), preloading(), client.getQueryData([API])]).toEqual([[API], false, undefined]);
  });
  it('AC7 past the server\'s CPU budget it pauses', async () => {
    const s = server({ [API]: [429, { error: { code: 'preload_budget' } }] });
    await preloadPaths(s.get, ['/t/desk-skills/DS-1'], SNAP, new AbortController().signal);
    expect(preloading()).toBe(false);
    expect(preloading(Date.now() + 10 * 60_000)).toBe(true);
  });
});

describe('DS-1977 AC1 the ticket pages of a list\'s rows on screen', () => {
  const REPO = '/api/repos/acme__desk-skills';
  const pages = (...keys) => ({ pages: Object.fromEntries(keys.map((key) => [key, { key, pr: null }])) });
  const url = (...keys) => `${REPO}/tickets?keys=${keys.join(',')}`;
  function List({ get, keys }) {
    const box = useRef(null);
    useRowPages(box, get, 'acme__desk-skills');
    return <table ref={box}><tbody>{keys.map((k) => <tr key={k} data-preload={`/t/desk-skills/${k}`}><td>{k}</td></tr>)}</tbody></table>;
  }
  // Rows 40 px high in a 768 px window, scrolled `down` rows.
  const layOut = (down) => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    const i = [...document.querySelectorAll('[data-preload]')].indexOf(this) - down;
    return { top: i * 40, bottom: i * 40 + 40 };
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('are read together before any pointer, so the page opened draws from the copy held', async () => {
    const s = server({ [url('DS-1', 'DS-2')]: pages('DS-1', 'DS-2') });
    render(<List get={s.get} keys={['DS-1', 'DS-2']} />);
    await waitFor(() => expect(held(API)).toEqual({ key: 'DS-1', pr: null }));
    expect(s.urls()).toEqual([url('DS-1', 'DS-2')]);
    expect(s.reads[0].headers[PRELOAD_HEADER]).toBe('1');
    cleanup();
    // Its own read never answers here, so what is drawn is what was held, on the first frame.
    render(<TicketPage path="/t/desk-skills/DS-1" go={() => {}} snapshot={SNAP} get={() => new Promise(() => {})} />);
    expect(document.querySelector('[data-pending], [aria-busy="true"]')).toBeNull();
    expect(client.getQueryState([API]).fetchStatus).toBe('fetching');
  });
  it('are the 80 nearest the screen, those on it first, and once scrolled to the rest, none asked for twice', async () => {
    layOut(5);
    const keys = Array.from({ length: 100 }, (_, i) => `DS-${i + 1}`);
    const s = server({});
    const get = (u, o) => { s.get(u, o); return Promise.resolve(json(pages(...u.split('=')[1].split(',').slice(1)))); };
    render(<List get={get} keys={keys} />);
    await waitFor(() => expect(held(`${REPO}/tickets/DS-6`)).toBeTruthy());
    const first = s.urls()[0].split('=')[1].split(',');
    expect(first.length).toBe(80);
    // Rows 5 to 25 touch the screen; the first of them the server left out.
    expect(first.slice(0, 21)).toEqual(keys.slice(4, 25));
    vi.restoreAllMocks();
    layOut(80);
    fireEvent.scroll(window);
    await waitFor(() => expect(s.reads.length).toBe(2));
    const rest = s.urls()[1].split('=')[1].split(',');
    expect(new Set([...first, ...rest]).size).toBe(first.length + rest.length);
    expect(rest).toContain('DS-100');
  });
  it('are asked for no more at once than the server answers, which refuses a longer list whole', () => {
    // Read in a child, as the server's modules need Node.
    const servers = execFileSync('node', ['--input-type=module', '-e', "import { PAGES_MAX } from '../bin/desk-ui-preload.mjs'; console.log(PAGES_MAX);"], { encoding: 'utf8' });
    expect(PAGES_MAX).toBe(Number(servers));
  });
  it('are read again once a minute, but not while the window is hidden', async () => {
    vi.useFakeTimers();
    const s = server({ [url('DS-1')]: pages('DS-1') });
    render(<List get={s.get} keys={['DS-1']} />);
    await vi.advanceTimersByTimeAsync(FRESH_MS + 1000);
    expect(s.reads.length).toBe(2);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(FRESH_MS);
    expect(s.reads.length).toBe(2);
    hidden.mockRestore();
  });
  it('a row the pointer rests on while they are read waits for them, and reads no page of its own', async () => {
    let answer;
    const s = server({});
    const get = (u, o) => (u === url('DS-1') ? (s.get(u, o), new Promise((ok) => { answer = () => ok(json(pages('DS-1'))); })) : s.get(u, o));
    const { signal } = new AbortController();
    const rows = preloadPages(get, 'acme__desk-skills', ['DS-1'], signal);
    const hovered = preloadPaths(get, ['/t/desk-skills/DS-1'], SNAP, signal);
    await waitFor(() => expect(answer).toBeTruthy());
    answer();
    await Promise.all([rows, hovered]);
    expect(s.urls()).toEqual([url('DS-1')]);
  });
});

describe('AC3 a page opened straight on its PR tab', () => {
  // The window's own reads: the page at once, the PR once the test answers it. Preloads answer from `held`.
  function page(held) {
    const preloads = [];
    let answer;
    const live = new Promise((ok) => { answer = (body, status) => ok(json(body, status)); });
    const get = (url, opts = {}) => {
      if (!opts.headers?.[PRELOAD_HEADER]) return url === `${API}/pr` ? live : Promise.resolve(json(PAGE));
      preloads.push(url);
      return Promise.resolve(held[url] ? json(held[url]) : json({ error: { code: 'not_held' } }, 404));
    };
    render(<TicketPage path="/t/desk-skills/DS-1/pr" go={() => {}} snapshot={SNAP} get={get} />);
    return { preloads, answer: (...a) => act(async () => { answer(...a); }) };
  }
  const MIRROR = { ...PR, source: 'mirror', as_of: '2026-12-22T09:00:00.000Z' };
  const LIVE = { pr: { number: 7 }, checks: [{ name: 'unit', status: 'failed', job_id: '13' }], source: 'github', as_of: '2026-12-22T09:05:00.000Z' };

  it('draws the mirror\'s checks while GitHub is out, then GitHub\'s, and loads each one\'s red log', async () => {
    const s = page({ [`${API}/pr`]: MIRROR, [`${API}/pr/jobs/12/log`]: LOG });
    expect(await screen.findByText('install')).toBeTruthy();
    await waitFor(() => expect(held(`${API}/pr/jobs/12/log`)).toEqual(LOG));
    expect(client.isFetching({ queryKey: [`${API}/pr`] })).toBe(1);
    await s.answer(LIVE);
    expect(await screen.findByText('unit')).toBeTruthy();
    expect(screen.queryByText('install')).toBeNull();
    await waitFor(() => expect(s.preloads).toEqual([`${API}/pr`, `${API}/pr/jobs/12/log`, `${API}/pr/jobs/13/log`]));
  });
  it('keeps a copy the window already draws where the mirror\'s is older', async () => {
    client.setQueryData([`${API}/pr`], { ok: true, body: LIVE, at: 0, saved: true });
    const s = page({ [`${API}/pr`]: MIRROR });
    await waitFor(() => expect(s.preloads).toEqual([`${API}/pr`, `${API}/pr/jobs/13/log`]));
    expect(screen.getByText('unit')).toBeTruthy();
    expect(held(`${API}/pr`)).toEqual(LIVE);
  });
  it('leaving while GitHub is out reads nothing more', async () => {
    const s = page({ [`${API}/pr`]: MIRROR });
    await waitFor(() => expect(s.preloads.length).toBe(2));
    cleanup();
    await s.answer(LIVE);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(s.preloads.length).toBe(2);
  });
});

describe('AC4 a notification shown', () => {
  it('has its item\'s list read though one was read just before it, and again once the server holds a new one', async () => {
    const at = '2026-12-22T09:00:00.000Z';
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const s = stubServer({ at, rev: 1, needs_you: { count: 1, put_off: 0, oldest_at: at }, machine: { running: 0, cap: 30, room: 7, avail_gib: 27.5 },
      repos: [{ ...SNAP.repos[0], error: null, running: 0, needs_you: 1, batches: [], production_broken: [], jira_browse: null }],
      no_batch: [], tickets: {}, inbox: { at, count: 1, needs_you: 1 } });
    const lists = [{ items: [{ id: 'old' }], generated_at: at }];
    const asked = [];
    const get = (url, opts) => {
      if (!opts?.headers?.[PRELOAD_HEADER]) return s.get(url, opts);
      asked.push(url);
      return Promise.resolve(url === '/api/inbox?settle=0' ? json(lists.at(-1)) : json({ error: { code: 'not_held' } }, 404));
    };
    let shown;
    render(<App deps={{ get, Events: s.Events, store: undefined, desk: { onPreload: (fn) => { shown = fn; } }, routes: { inbox: () => null } }} />);
    await screen.findByText(/^As of /);
    client.setQueryData([INBOX_KEY], { ok: true, body: { items: [], generated_at: at }, at: 1 });
    act(() => shown('/inbox/acme__desk-skills/DS-1/parked'));
    await waitFor(() => expect(held(INBOX_KEY)).toEqual(lists[0]));

    const later = '2026-12-22T09:00:05.000Z';
    lists.push({ items: [{ id: 'old' }, { id: 'new', ticket: 'DS-1' }], generated_at: later });
    s.send('inbox', { at: later, count: 2, needs_you: 2 });
    await waitFor(() => expect(held(INBOX_KEY)).toEqual(lists[1]));
    expect(asked.filter((u) => u.startsWith('/api/inbox'))).toEqual(['/api/inbox?settle=0', '/api/inbox?settle=0']);
    expect(s.get.mock.calls.some(([u]) => u.startsWith('/api/inbox'))).toBe(false);
  });
});

function Preloads({ get, paths }) { usePreload(get, paths, SNAP); return null; }
function Rows({ get }) {
  const hover = useHoverPreload(get, SNAP);
  return <table {...hover}><tbody><tr data-preload="/repos/acme__desk-skills"><td><button type="button">Open</button></td></tr></tbody></table>;
}

describe('AC6 a preload no longer wanted is cancelled', () => {
  it('moving on aborts the read in flight, and the next one goes', async () => {
    const s = server({ [API]: 'hang', '/api/repos/acme__desk-skills': { rows: [] } });
    const { rerender, unmount } = render(<Preloads get={s.get} paths={['/t/desk-skills/DS-1']} />);
    await waitFor(() => expect(s.urls()).toEqual([API]));
    rerender(<Preloads get={s.get} paths={['/repos/acme__desk-skills']} />);
    expect(s.reads[0].signal.aborted).toBe(true);
    await waitFor(() => expect(held('/api/repos/acme__desk-skills')).toEqual({ rows: [] }));
    expect(client.getQueryData([API])).toBeUndefined();
    unmount();
  });
  it('leaving the screen aborts it', async () => {
    const s = server({ [API]: 'hang' });
    const { unmount } = render(<Preloads get={s.get} paths={['/t/desk-skills/DS-1']} />);
    await waitFor(() => expect(s.reads.length).toBe(1));
    unmount();
    expect(s.reads[0].signal.aborted).toBe(true);
  });
});

describe('AC2 a row the pointer rests on, or focus lands on', () => {
  it('is preloaded once the pointer has rested HOVER_MS, not before', async () => {
    const s = server({ '/api/repos/acme__desk-skills': { rows: [] } });
    const { container } = render(<Rows get={s.get} />);
    fireEvent.pointerOver(container.querySelector('td'));
    await act(() => new Promise((r) => setTimeout(r, HOVER_MS / 2)));
    expect(s.reads.length).toBe(0);
    await waitFor(() => expect(s.urls()).toEqual(['/api/repos/acme__desk-skills']));
  });
  it('a pointer that leaves first reads nothing; one that leaves mid-read cancels it', async () => {
    const s = server({ '/api/repos/acme__desk-skills': 'hang' });
    const { container } = render(<Rows get={s.get} />);
    fireEvent.pointerOver(container.querySelector('td'));
    fireEvent.pointerLeave(container.querySelector('table'));
    await act(() => new Promise((r) => setTimeout(r, HOVER_MS * 2)));
    expect(s.reads.length).toBe(0);
    fireEvent.pointerOver(container.querySelector('td'));
    await waitFor(() => expect(s.reads.length).toBe(1));
    fireEvent.pointerLeave(container.querySelector('table'));
    expect(s.reads[0].signal.aborted).toBe(true);
  });
  it('keyboard focus preloads at once', async () => {
    const s = server({ '/api/repos/acme__desk-skills': { rows: [] } });
    const { container } = render(<Rows get={s.get} />);
    act(() => container.querySelector('button').focus());
    await waitFor(() => expect(s.urls()).toEqual(['/api/repos/acme__desk-skills']));
  });
});
