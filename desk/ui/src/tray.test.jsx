import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { remember } from './resources.js';
import { OFFLINE_SINCE, Tray, readGlance, topItems } from './tray.jsx';

const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const ago = (mins) => new Date(Date.now() - mins * 60000).toISOString();
const DAY = 24 * 60;

// The fixtures the canvas boards draw (section 09 System: Tray · items, nothing needs you, server down, offline).
const SNAPSHOT = {
  at: at(10, 6),
  needs_you: { count: 25, put_off: 0, for_session: 0, oldest_at: ago(12 * DAY + 14 * 60 + 5) },
  machine: { running: 7, cap: 30, room: 7, avail_gib: 27.5 },
  usage: { pct: { five_hour: 32, seven_day: 88 }, reading: { at: Date.now(), none: [], five_hour: { utilization: 0.32, resetsAt: Date.now() / 1000 + 3600 }, seven_day: { utilization: 0.88, resetsAt: Date.parse(at(8, 0)) / 1000 + 4 * 86400 } } },
  health: { failing: [] },
  repos: [],
};
const item = (id, key, question, mins, more = {}) => ({ id, key, ticket: key, kind: 'parked', repo: 'studia-web', batch: 'SV-1', question, since: ago(mins), actions: [], ...more });
const ITEMS = [
  item('studia-web SV-3880', 'SV-3880', 'Worktree in use by another session', 18 * 60),
  item('studia-web SV-3844', 'SV-3844', 'External-shape change', 8 * DAY),
  item('studia-web SV-3901', 'SV-3901', 'Review gate needs pullbot', DAY),
  item('studia-web SV-3990', 'SV-3990', 'A fourth item', 60),
  item('studia-web SV-4001', 'SV-4001', 'Production is broken: checkout 500s', 30, { production_broken: true }),
];
const INBOX = { items: ITEMS, next_pass_at: at(10, 11) };

const serve = (table) => vi.fn((url) => (url in table ? (table[url] instanceof Error ? Promise.reject(table[url]) : json(table[url])) : new Promise(() => {})));
const bridge = () => ({ trayOpen: vi.fn(async () => true), trayStart: vi.fn(async () => true), trayClose: vi.fn(async () => true) });
const text = () => screen.getByRole('main').textContent;

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('the menu-bar popover', () => {
  it.each([false, true])('shows role accounts and their own available windows (shared: %s)', async (shared) => {
    const coder = { n: 1, role: 'Default coder', provider: 'Claude', account: 'coder@example.com', also_reviewer: shared,
      windows: { five_hour: { pct: 32, resets_at: null }, seven_day: null, monthly: null } };
    const reviewer = { ...coder, n: 2, role: 'Reviewer', account: 'review@example.com', also_reviewer: false,
      windows: { five_hour: null, seven_day: { pct: 88, resets_at: null }, monthly: null } };
    const snapshot = { ...SNAPSHOT, usage: { defaults: shared ? [coder] : [reviewer, coder] } };
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': snapshot, '/api/inbox': INBOX })} />);
    await screen.findByText(shared ? 'Coder & reviewer' : 'Default coder');
    const groups = [...document.querySelectorAll('[data-usage] section')];
    expect(groups).toHaveLength(shared ? 1 : 2);
    expect(groups.at(-1).textContent).toContain('coder@example.com');
    expect(groups.at(-1).textContent).toContain('5h32%');
    expect(groups.at(-1).textContent).not.toContain('7d');
    // One entry for both roles, its label the design's, so nothing after the account takes its room.
    if (shared) expect(groups[0].firstChild.textContent).toBe('Coder & reviewerClaudecoder@example.com');
    else expect(groups[0].textContent).toBe('ReviewerClaudereview@example.com7d88%');
    expect(screen.getAllByRole('button', { name: /Open Desk|Answer next/ })).toHaveLength(2);
  });

  // now is Wednesday 23 December 2026, 22:30: a time for a 5-hour window even past midnight, then a time
  // today, a weekday within the week and a date after it.
  it.each([
    ['five_hour', new Date(2026, 11, 23, 23, 15), '5h 23:15'],
    ['five_hour', new Date(2026, 11, 24, 1, 30), '5h 01:30'],
    ['seven_day', new Date(2026, 11, 23, 23, 0), '7d 23:00'],
    ['seven_day', new Date(2026, 11, 27, 17, 0), '7d Sun'],
    ['monthly', new Date(2027, 0, 12, 9, 0), 'Month 12 Jan'],
  ])('AC4 a %s window says when it resets (%s)', async (k, resets, label) => {
    const windows = { five_hour: null, seven_day: null, monthly: null, [k]: { pct: 32, resets_at: resets.getTime() } };
    const snapshot = { ...SNAPSHOT, usage: { defaults: [{ n: 1, role: 'Default coder', provider: 'Claude', account: 'coder@example.com', also_reviewer: false, windows }] } };
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': snapshot, '/api/inbox': INBOX })} now={() => new Date(2026, 11, 23, 22, 30).getTime()} />);
    await screen.findByText('Default coder');
    expect(document.querySelector('[data-usage] section').lastChild.textContent).toBe(`${label}32%`);
  });

  it('AC1 reads the count and the oldest, health, workers and usage, and the top 3 items, production broken first', async () => {
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': SNAPSHOT, '/api/inbox': INBOX })} online={() => true} />);
    const head = await screen.findByText(/need you/);
    expect(head.closest('[data-head]').textContent).toBe('◆25 need you· oldest 12d 14hHealthy');
    expect(document.querySelector('[data-workers]').textContent).toBe('7 workers · cap 30 · 27.5 GiB free');
    const usage = document.querySelector('[data-usage]');
    expect(usage.textContent).toMatch(/^Claude 5h32%7d \w{3}88%$/);
    const rows = within(screen.getByRole('list', { name: 'Needs you' })).getAllByRole('button');
    expect(rows.map((r) => r.dataset.item)).toEqual(['studia-web SV-4001', 'studia-web SV-3880', 'studia-web SV-3844']);
    expect(rows[0].className).toContain('text-fail');
    expect(rows[2].textContent).toBe('SV-3844External-shape change8d 0h');
    expect(screen.getByRole('button', { name: 'Open Desk' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Answer next' })).toBeTruthy();
  });

  it('AC1 says how many health checks fail, where any do', async () => {
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': { ...SNAPSHOT, health: { failing: ['gh'] } }, '/api/inbox': INBOX })} online={() => true} />);
    expect((await screen.findByText(/check failing/)).textContent).toBe('✕1 check failing');
  });

  it('AC1 reads the Health badge count the desk app server sends in place of the list', async () => {
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': { ...SNAPSHOT, health: { failing: 2, total: 9, rev: 'r' } }, '/api/inbox': INBOX })} online={() => true} />);
    expect((await screen.findByText(/checks failing/)).textContent).toBe('✕2 checks failing');
  });

  it('AC3 with nothing needing Ben, reads Nothing needs you and the next pass', async () => {
    const zero = { ...SNAPSHOT, needs_you: { count: 0, put_off: 0, for_session: 0, oldest_at: null } };
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': zero, '/api/inbox': { items: [], next_pass_at: at(10, 11) } })} online={() => true} />);
    expect((await screen.findByText(/Nothing needs you/)).closest('[data-head]').textContent).toBe('✓Nothing needs youHealthy');
    expect(document.querySelector('[data-quiet]').textContent).toBe('Next pass 10:11. 7 workers are running.');
    expect(screen.queryByRole('button', { name: 'Answer next' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Desk' })).toBeTruthy();
  });

  it('an Inbox item desk-q\'s count leaves out (a red main) is counted and listed, never Nothing needs you', async () => {
    const zero = { ...SNAPSHOT, needs_you: { count: 0, put_off: 0, for_session: 0, oldest_at: null } };
    const red = item('studia-web main', 'main', 'main is red: tests', 45);
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': zero, '/api/inbox': { count: 1, items: [red], next_pass_at: at(10, 11) } })} online={() => true} />);
    expect((await screen.findByText(/needs you/)).closest('[data-head]').textContent).toBe('◆1 needs youHealthy');
    expect(within(screen.getByRole('list', { name: 'Needs you' })).getAllByRole('button').map((r) => r.dataset.item)).toEqual(['studia-web main']);
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
  });

  it('with the Inbox unread and the snapshot\'s 0, it says Desk can\'t read its state, never Nothing needs you', async () => {
    const zero = { ...SNAPSHOT, needs_you: { count: 0, put_off: 0, for_session: 0, oldest_at: null } };
    const get = vi.fn((url) => (url === '/api/snapshot' ? json(zero) : json({ error: 'boom' }, 500)));
    render(<Tray desk={bridge()} get={get} online={() => true} />);
    expect((await screen.findByText(/can't read its state/)).closest('[data-head]').textContent).toBe("Desk can't read its state");
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Desk' })).toBeTruthy();
  });

  it('AC4 with the server not answering, reads Desk\'s server isn\'t running. with Start it', async () => {
    // The window read the snapshot last, before the server stopped.
    remember('/api/snapshot', SNAPSHOT);
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': new TypeError('Failed to fetch') })} online={() => true} />);
    expect((await screen.findByText(/server isn't running/)).textContent).toBe("Desk's server isn't running.");
    expect(text()).toContain('Workers and the supervisor keep running. The window shows the copy from 10:06.');
    expect(screen.getByRole('button', { name: 'Start it' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Answer next' })).toBeNull();
  });

  it('AC5 Start it starts the server\'s job, then shows the counts once it answers', async () => {
    const desk = bridge();
    let up = false;
    const get = vi.fn((url) => {
      if (!up) return Promise.reject(new TypeError('Failed to fetch'));
      return url === '/api/snapshot' ? json(SNAPSHOT) : json(INBOX);
    });
    desk.trayStart = vi.fn(async () => { up = true; return true; });
    render(<Tray desk={desk} get={get} online={() => true} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start it' }));
    expect(await screen.findByText(/25 need you/)).toBeTruthy();
    expect(desk.trayStart).toHaveBeenCalledTimes(1);
  });

  it('AC6 with the Mac offline since 10:02, reads As of 10:02', async () => {
    localStorage.setItem(OFFLINE_SINCE, String(Date.parse(at(10, 2))));
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': SNAPSHOT, '/api/inbox': INBOX })} online={() => false} />);
    expect((await screen.findByText(/As of/)).textContent).toBe('◌ As of 10:02');
    expect(screen.getByText(/25 need you/).closest('[data-head]').textContent).not.toContain('oldest');
  });

  it('AC6 with nothing needing Ben and the Mac offline since 10:02, still reads As of 10:02', async () => {
    localStorage.setItem(OFFLINE_SINCE, String(Date.parse(at(10, 2))));
    const zero = { ...SNAPSHOT, needs_you: { count: 0, put_off: 0, for_session: 0, oldest_at: null } };
    render(<Tray desk={bridge()} get={serve({ '/api/snapshot': zero, '/api/inbox': { items: [], next_pass_at: at(10, 11) } })} online={() => false} />);
    expect((await screen.findByText(/Nothing needs you/)).closest('[data-head]').textContent).toBe('✓Nothing needs you◌ As of 10:02');
  });

  it('a server that answers without its snapshot says Desk can\'t read its state, with Open Desk and no Start it', async () => {
    const get = vi.fn(() => json({ error: 'boom' }, 500));
    expect((await readGlance({ get })).state).toBe('error');
    const desk = bridge();
    render(<Tray desk={desk} get={get} online={() => true} />);
    expect(await screen.findByText("Desk can't read its state")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start it' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Desk' }));
    expect(desk.trayOpen).toHaveBeenCalledWith(null);
  });

  it('AC7 a row brings Desk\'s window to the front on that item', async () => {
    const desk = bridge();
    render(<Tray desk={desk} get={serve({ '/api/snapshot': SNAPSHOT, '/api/inbox': INBOX })} online={() => true} />);
    const row = (await screen.findAllByRole('button')).find((b) => b.dataset.item === 'studia-web SV-3844');
    fireEvent.click(row);
    expect(desk.trayOpen).toHaveBeenCalledWith('/inbox/studia-web%20SV-3844');
  });

  it('AC8 Answer next opens the first item; AC9 Open Desk opens the window where it was', async () => {
    const desk = bridge();
    render(<Tray desk={desk} get={serve({ '/api/snapshot': SNAPSHOT, '/api/inbox': INBOX })} online={() => true} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Answer next' }));
    expect(desk.trayOpen).toHaveBeenLastCalledWith('/inbox/studia-web%20SV-4001');
    fireEvent.click(screen.getByRole('button', { name: 'Open Desk' }));
    expect(desk.trayOpen).toHaveBeenLastCalledWith(null);
  });

  it('Esc closes the popover', async () => {
    const desk = bridge();
    render(<Tray desk={desk} get={serve({ '/api/snapshot': SNAPSHOT, '/api/inbox': INBOX })} online={() => true} />);
    await screen.findByText(/need you/);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(desk.trayClose).toHaveBeenCalledTimes(1);
  });

  it('a server that refuses the window\'s sign-in says so, rather than calling it down', async () => {
    const get = vi.fn(() => json({}, 401));
    expect((await readGlance({ get })).state).toBe('signed-out');
    render(<Tray desk={bridge()} get={get} online={() => true} />);
    expect(await screen.findByText("Desk isn't signed in")).toBeTruthy();
  });

  it('the top 3 keep needs-you\'s order behind the production-broken ones', () => {
    expect(topItems(ITEMS).map((i) => i.key)).toEqual(['SV-4001', 'SV-3880', 'SV-3844']);
    expect(topItems([])).toEqual([]);
  });
});
