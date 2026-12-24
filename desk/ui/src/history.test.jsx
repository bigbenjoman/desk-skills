import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { HistoryScreen, navigate, startHistory, useHistory, WarmVisits } from './history.jsx';
import { useKept } from './kept.js';
import { client, newClient, restoreSaved, useResource } from './resources.js';
import { json, memoryStore, stubServer } from './test-server.js';
import { Queue as RealQueue } from './queue.jsx';
import { ReposRoute } from './repos.jsx';

const key = (value) => fireEvent.keyDown(window, { key: value, metaKey: true });
beforeEach(() => { window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }); });
afterEach(() => { cleanup(); sessionStorage.clear(); });

describe('screen history', () => {
  it('walks both ways, stops at the ends, ignores the same path and drops the forward branch', () => {
    const a = startHistory('/repos/a');
    expect(navigate(a, -1)).toBe(a);
    expect(navigate(a, '/repos/a')).toBe(a);
    const b = navigate(a, '/t/a/DS-1');
    const c = navigate(b, '/inbox');
    expect(navigate(c, 1)).toBe(c);
    const back = navigate(c, -1);
    expect(back.entries[back.index].path).toBe('/t/a/DS-1');
    expect(navigate(back, 1)).toEqual(c);
    expect(navigate(navigate(back, -1), '/settings').entries.map((e) => e.path)).toEqual(['/repos/a', '/settings']);
  });

  it('replaces a redirect entry without dropping the forward visit or its state', () => {
    const first = startHistory('/repos/a');
    const second = navigate(first, '/inbox/repo/a');
    const third = navigate(second, '/t/a/DS-1');
    const back = navigate(third, -1);
    back.entries[back.index].values.selection = 'DS-2';
    const replaced = navigate(back, '/inbox', { replace: true });
    expect(replaced.entries.map((e) => e.path)).toEqual(['/repos/a', '/inbox', '/t/a/DS-1']);
    expect(replaced.entries[replaced.index].values.selection).toBe('DS-2');
    expect(navigate(replaced, 1).entries[2].path).toBe('/t/a/DS-1');
  });

  it('recovers an evicted visit’s resource answer from disk', async () => {
    const store = memoryStore(), writer = newClient();
    const persister = await restoreSaved({ c: writer, store, writeMs: 0 });
    const data = { ok: true, body: { rows: ['from disk'] } };
    writer.setQueryData(['/api/repos/0'], data, { updatedAt: Date.now() });
    await persister.flush();
    persister.stop();
    const warm = new WarmVisits(), c = newClient();
    const entry = { path: '/repos/0', resources: [['/api/repos/0']] };
    await warm.restore(entry, c, store);
    expect(c.getQueryData(['/api/repos/0'])).toMatchObject({ ok: true, body: { rows: ['from disk'] }, saved: true });
    expect(warm.held.get(entry)?.[0]?.data).toMatchObject(data);
    c.clear();
    writer.clear();
  });

  it('replaces a transient route without dropping forward history or visit state', () => {
    const h = navigate(navigate(startHistory('/inbox'), '/inbox/repo/a'), '/settings');
    const back = navigate(h, -1);
    back.entries[back.index].values.repo = 'a';
    const replaced = navigate(back, '/inbox', { replace: true });
    expect(replaced.index).toBe(1);
    expect(replaced.entries.map((e) => e.path)).toEqual(['/inbox', '/inbox', '/settings']);
    expect(replaced.entries[1].values).toEqual({ repo: 'a' });
    expect(replaced.entries[2]).toBe(h.entries[2]);
    expect(navigate(replaced, 1).index).toBe(2);
  });

  it('keeps data for only five visits out of more than twenty, then falls back to the resource cache', () => {
    const warm = new WarmVisits(), c = newClient();
    const visits = Array.from({ length: 25 }, (_, n) => ({ path: `/repos/${n}` }));
    const data = { ok: true, body: { rows: ['kept'] } };
    c.setQueryData(['/api/repos/0'], data);
    visits.forEach((e, n) => warm.keep(e, [{ key: [`/api/repos/${n}`], data, at: 123 }]));
    expect(warm.held.size).toBe(5);
    expect([...warm.held.keys()]).toEqual(visits.slice(-5));
    const newer = { ok: true, body: { rows: ['cached since'] } };
    c.setQueryData(['/api/repos/0'], newer);
    warm.restore(visits[0], c);
    expect(c.getQueryData(['/api/repos/0'])).toEqual(newer);
    expect(warm.held.size).toBe(5);
    warm.restore(visits[24], c);
    expect(c.getQueryData(['/api/repos/24'])).toEqual(data);
    const history = visits.reduce((h, e) => navigate(h, e.path), startHistory());
    expect(history.entries).toHaveLength(26);
    expect(navigate(history, -1).index).toBe(24);
    c.clear();
  });

  it('restores selection by item id, filters and nested scroll, and keeps the stack through a reload', () => {
    function Page({ go }) {
      const [selected, select] = useKept('selection', 'a');
      const [filter, setFilter] = useKept('filter', '');
      return <div data-scroll=""><input aria-label="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {['a', 'b'].map((id) => <button key={id} data-item={id} aria-pressed={selected === id} onClick={() => select(id)}>{id}</button>)}
        <button onClick={() => go('/ticket')}>Ticket</button></div>;
    }
    function Probe() {
      const { entry, go, restoreKey } = useHistory('/queue');
      return <><span>{entry.path}</span><HistoryScreen key={`${entry.path}:${restoreKey}`} entry={entry}><Page go={go} /></HistoryScreen></>;
    }
    render(<Probe />);
    fireEvent.click(screen.getByText('b'));
    screen.getByText('b').focus();
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'mine' } });
    document.querySelector('[data-scroll]').scrollTop = 311;
    fireEvent.click(screen.getByText('Ticket'));
    expect(screen.getByLabelText('Filter').value).toBe('');
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'ticket filter' } });
    key('[');
    expect(screen.getByText('/queue')).toBeTruthy();
    expect(screen.getByText('b').getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(screen.getByText('b'));
    expect(screen.getByLabelText('Filter').value).toBe('mine');
    expect(document.querySelector('[data-scroll]').scrollTop).toBe(311);
    key(']');
    expect(screen.getByText('/ticket')).toBeTruthy();
    expect(screen.getByLabelText('Filter').value).toBe('ticket filter');
    act(() => window.dispatchEvent(new Event('pagehide')));
    cleanup();
    render(<Probe />);
    expect(screen.getByText('/ticket')).toBeTruthy();
    key('[');
    expect(screen.getByText('/queue')).toBeTruthy();
    expect(screen.getByText('b').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Filter').value).toBe('mine');
    expect(document.querySelector('[data-scroll]').scrollTop).toBe(311);
  });

  it('reapplies saved scroll and focus when cold content arrives', async () => {
    function Cold() {
      const [ready, setReady] = useState(false);
      useEffect(() => { const timer = setTimeout(() => setReady(true), 0); return () => clearTimeout(timer); }, []);
      return ready ? <div data-row="DS-1" tabIndex={0}>Row</div> : <p>Loading</p>;
    }
    const entry = { values: {}, scroll: [[0, 420, 0]], focus: ['data-row', 'DS-1'] };
    const { container } = render(<div><HistoryScreen entry={entry}><Cold /></HistoryScreen></div>);
    const row = await screen.findByText('Row');
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(container.firstChild.scrollTop).toBe(420);
  });

  it('stops reapplying the saved place once the user scrolls, so a later refresh keeps where they moved to', async () => {
    function Rows({ n }) { return <>{Array.from({ length: n }, (_, i) => <div key={i} data-row={`DS-${i}`} tabIndex={0}>{i}</div>)}</>; }
    const entry = { values: {}, scroll: [[0, 420, 0]], focus: ['data-row', 'DS-1'] };
    const { container, rerender } = render(<div><HistoryScreen entry={entry}><Rows n={2} /></HistoryScreen></div>);
    const frame = container.firstChild;
    expect(frame.scrollTop).toBe(420);
    fireEvent.wheel(frame);
    frame.scrollTop = 90;
    act(() => document.querySelector('[data-row="DS-0"]').focus());
    await act(async () => { rerender(<div><HistoryScreen entry={entry}><Rows n={3} /></HistoryScreen></div>); });
    expect(document.querySelectorAll('[data-row]')).toHaveLength(3);
    expect(frame.scrollTop).toBe(90);
    expect(document.activeElement.getAttribute('data-row')).toBe('DS-0');
  });

  it('gives a nested pane its own offset back after rows were added before it', () => {
    function Page({ n }) {
      return <>{Array.from({ length: n }, (_, i) => <div key={i} data-row={`DS-${i}`}>{i}</div>)}<div data-detail="">detail</div></>;
    }
    const entry = { values: {} };
    const first = render(<div><HistoryScreen entry={entry}><Page n={2} /></HistoryScreen></div>);
    document.querySelector('[data-row="DS-1"]').scrollTop = 0;
    document.querySelector('[data-detail]').scrollTop = 250;
    first.unmount();
    render(<div><HistoryScreen entry={entry}><Page n={4} /></HistoryScreen></div>);
    expect(document.querySelector('[data-detail]').scrollTop).toBe(250);
    expect([...document.querySelectorAll('[data-row]')].map((el) => el.scrollTop)).toEqual([0, 0, 0, 0]);
  });

  it('App opens kept data synchronously on back and forward, then refreshes without changing the selected id', async () => {
    let reply;
    const server = stubServer({ at: new Date().toISOString(), repos: [] });
    let again = false;
    const get = (url, opts) => url === '/api/repos/a'
      ? again ? new Promise((ok) => { reply = ok; }) : Promise.resolve(json({ rows: ['a', 'b'] })) : server.get(url, opts);
    function Queue({ get, go }) {
      const { data } = useResource(get, '/api/repos/a');
      const [selected, select] = useKept('selection', 'a');
      return <><div>{(data?.body.rows ?? []).map((id) => <button key={id} data-row={id} aria-pressed={selected === id} onClick={() => select(id)}>{id}</button>)}</div>
        <button onClick={() => go('/t/a/DS-1')}>Ticket</button></>;
    }
    const ticket = vi.fn(({ go }) => <button onClick={() => go('/inbox')}>Open inbox</button>);
    const deps = { ...server, get, routes: { repos: Queue, ticket, inbox: () => <p>Inbox screen</p> } };
    render(<App deps={deps} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    key('2');
    await screen.findByText('b');
    fireEvent.click(screen.getByText('b'));
    const scroller = document.querySelector('.overflow-auto');
    scroller.scrollTop = 420;
    fireEvent.scroll(scroller);
    fireEvent.click(screen.getByText('Ticket'));
    fireEvent.click(screen.getByText('Open inbox'));
    key('[');
    expect(screen.getByText('Open inbox')).toBeTruthy();
    again = true;
    key('[');
    expect(screen.getByText('b').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.overflow-auto').scrollTop).toBe(420);
    await act(async () => { reply(json({ rows: ['c', 'b', 'a'] })); });
    expect(screen.getByText('c')).toBeTruthy();
    expect(screen.getByText('b').getAttribute('aria-pressed')).toBe('true');
    key(']');
    expect(screen.getByText('Open inbox')).toBeTruthy();
    expect(ticket).toHaveBeenCalled();
    expect(client.getQueryData(['/api/repos/a']).body.rows).toEqual(['c', 'b', 'a']);
  });

  it('returns to a real Queue with its focused ticket and scroll, then reorders its rows in place', async () => {
    const rows = ['DS-1', 'DS-2'].map((key, i) => ({ key, group: 'ready', state: 'ready', pos: i + 1, title: `${key} title`, need: '', holders: [], behind: [] }));
    const body = { id: 'a', slug: 'a', name: 'a', repo: 'a', figures: {}, passes: {}, rows };
    const server = stubServer({ at: new Date().toISOString(), repos: [] });
    let reply, again = false;
    const get = (url, opts) => url === '/api/repos/a'
      ? again ? new Promise((ok) => { reply = ok; }) : Promise.resolve(json(body)) : server.get(url, opts);
    const repos = (props) => <><button onClick={() => props.go('/repos/b')}>Other Queue</button><RealQueue {...props} /></>;
    render(<App deps={{ ...server, get, desk: { onDeepLink: (open) => open('/repos/a') },
      routes: { repos, ticket: () => <p>Ticket screen</p> } }} />);
    await screen.findByText('DS-2 title');
    const row = () => document.querySelector('[data-row="DS-2"]');
    act(() => row().focus());
    const scroller = document.querySelector('.overflow-auto');
    scroller.scrollTop = 425;
    fireEvent.scroll(scroller);
    fireEvent.click(row());
    expect(screen.getByText('Ticket screen')).toBeTruthy();
    again = true;
    key('[');
    expect(screen.getByText('DS-2 title')).toBeTruthy();
    expect(document.activeElement).toBe(row());
    expect(document.querySelector('.overflow-auto').scrollTop).toBe(425);
    const selected = row();
    await act(async () => { reply(json({ ...body, rows: [...rows].reverse() })); });
    expect(row()).toBe(selected);
    expect(document.activeElement).toBe(selected);
    expect(document.querySelector('.overflow-auto').scrollTop).toBe(425);
    // A normal move to an unread Queue still keeps the old one visible until that read answers.
    fireEvent.click(screen.getByText('Other Queue'));
    expect(screen.getByText('DS-2 title').closest('[inert]')).toBeTruthy();
  });

  it('gives focus back to the control a page was opened from, in rows that take no focus themselves', async () => {
    const home = (name, more) => ({ id: `acme__${name}`, slug: `acme__${name}`, name, error: null, live: true, last_pass_at: null, last_pass: '', running: 1, ready: 0, merging: 0, waiting: 0,
      needs_you: 0, put_off: 0, done: 0, workers: null, all_done_by: '', batches: [], ...more });
    const homes = [home('a'), home('b', { needs_you: 2 })];
    const rows = ['DS-1', 'DS-2'].map((k) => ({ key: k, group: 'running', state: 'running', pos: null, title: `${k} title`, need: '', holders: [], behind: [] }));
    const server = stubServer({ at: new Date().toISOString(), repos: [] });
    const bodies = { '/api/repos': { repos: homes, no_batch: [], not_set_up: [] }, '/api/repos/acme__b': { id: 'acme__b', slug: 'acme__b', name: 'b', repo: 'b', figures: {}, passes: {}, rows } };
    const get = (url, opts) => (bodies[url] ? Promise.resolve(json(bodies[url])) : server.get(url, opts));
    render(<App deps={{ ...server, get, routes: { repos: ReposRoute, inbox: () => <p>Inbox screen</p>, ticket: () => <p>Ticket screen</p> } }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    key('2');
    const control = (row, at = 0) => document.querySelector(row).querySelectorAll('a, button')[at];
    const there = async (find, page) => {
      act(() => find().focus());
      const label = find().textContent;
      fireEvent.click(find());
      await screen.findByText(page);
      expect(document.activeElement).toBe(document.body);
      key('[');
      await waitFor(() => expect(document.activeElement).toBe(find()));
      expect(find().textContent).toBe(label);
    };
    await waitFor(() => expect(document.querySelector('[data-repo="acme__b"] button')).toBeTruthy());
    await there(() => control('tr[data-repo="acme__b"]', 1), 'Inbox screen');
    await there(() => control('tr[data-repo="acme__b"]'), 'DS-2 title');
    fireEvent.click(control('tr[data-repo="acme__b"]'));
    await screen.findByText('DS-2 title');
    expect(document.querySelector('[data-row="DS-2"]').tabIndex).toBe(-1);
    await there(() => control('[data-row="DS-2"]'), 'Ticket screen');
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    await there(() => control('[data-card="DS-2"]'), 'Ticket screen');
  });

  it('finds a control that is in no row by its words, among others saying the same', () => {
    const entry = { values: {} };
    const page = (names) => <div><HistoryScreen entry={entry}>{names.map((n, i) => <a key={i} href="#x">{n}</a>)}</HistoryScreen></div>;
    const first = render(page(['DS-1', 'DS-2', 'DS-2', 'All changes']));
    screen.getAllByText('DS-2')[1].focus();
    first.unmount();
    render(page(['New', 'DS-1', 'DS-2', 'DS-2']));
    expect(document.activeElement).toBe(screen.getAllByText('DS-2')[1]);
    cleanup();
    render(page(['DS-1', 'DS-2']));
    expect(document.activeElement).toBe(document.body);
  });

  it('finds a control by its group or fold, though the count in its words moved', () => {
    const page = (entry, n) => <div><HistoryScreen entry={entry}>
      <section data-group="held"><button>Fold</button><button>Show all 2</button></section>
      <section data-group="waiting"><button>Fold</button><button>Show all {n}</button></section>
      <details data-fold="merge" open><summary>Merge time, over {n} PRs</summary></details>
    </HistoryScreen></div>;
    for (const find of [() => document.querySelector('[data-group="waiting"]').lastElementChild, () => document.querySelector('summary')]) {
      const entry = { values: {} };
      const first = render(page(entry, 12));
      act(() => find().focus());
      first.unmount();
      render(page(entry, 13));
      expect(document.activeElement).toBe(find());
      cleanup();
    }
  });

  it('leaves focus to the nearest control before one that has gone, and to none when the row has', () => {
    const entry = { values: {}, focus: ['data-worker', 'DS-1', 0, 2] };
    const page = (id, names) => <div><HistoryScreen entry={entry}><article data-worker={id}>{names.map((n) => <button key={n}>{n}</button>)}</article></HistoryScreen></div>;
    render(page('DS-1', ['Stop', 'Open']));
    expect(document.activeElement).toBe(screen.getByText('Open'));
    cleanup();
    entry.focus = ['data-worker', 'DS-1', 0, 1];
    render(page('DS-2', ['Stop', 'Open']));
    expect(document.activeElement).toBe(document.body);
  });
});
