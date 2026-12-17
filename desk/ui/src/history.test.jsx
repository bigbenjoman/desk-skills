import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { HistoryScreen, navigate, startHistory, useHistory, WarmVisits } from './history.jsx';
import { useKept } from './kept.js';
import { client, newClient, useResource } from './resources.js';
import { json, stubServer } from './test-server.js';
import { Queue as RealQueue } from './queue.jsx';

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
      const { entry, go, index } = useHistory('/queue');
      return <><span>{entry.path}</span><HistoryScreen key={index} entry={entry}><Page go={go} /></HistoryScreen></>;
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
});
