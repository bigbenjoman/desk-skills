import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { HOVER_MS, PRELOAD_HEADER, preloadPaths, preloading, readsOf, resetPreload, useHoverPreload, usePreload } from './preload.js';
import { client, INBOX_KEY } from './resources.js';
import { json } from './test-server.js';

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
