import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prefs, usePrefs } from './color-scheme.js';
import { StartPanel } from './conversations.jsx';
import { json } from './test-server.js';

const ID = '0123456789abcdef';
const SNAP = {
  repos: [{ slug: 'studia__studia-web', name: 'studia-web' }],
  subscriptions: { claude: [{ name: 'work-2', email: 'ops@studia.example', label: 'ops@studia.example', off: false, limit: null, reading: null }], codex: [],
    repos: [{ slug: 'studia__studia-web', name: 'studia-web', email: 'ops@studia.example', source: 'row', known: true, on: 'work-2' }] },
  machine: { cap: 30 },
};
const PLAN = { folder: '~/studia/studia-web-worktrees/SV-3880', copy: false, branch: null, busy: null, worker: false, parked: false };
const RUNNING = { id: ID, skill: 'desk-ticket', ticket: 'SV-3880', repo: 'studia__studia-web', cwd: '~/studia/studia-web-worktrees/SV-3880', state: 'running', code: null, startedAt: '2026-12-06T09:00:00.000Z' };

// The server: GET /api/terminals answers `terminals`, POST /api/terminals opens one, stdin and resize take anything.
function api({ terminals = { available: true, items: [] } } = {}) {
  return vi.fn(async (url, init) => {
    if (url.startsWith('/api/sessions/start?')) return json(PLAN);
    if (url === '/api/terminals' && init?.method === 'POST') return json(JSON.parse(init.body).place === 'terminal' ? { command: 'cd … && claude' } : { id: ID, sessionId: 'x' }, 201);
    if (url === '/api/terminals') return json(terminals);
    if (url.startsWith(`/api/terminals/${ID}/`)) return json({ ok: true }, 202);
    return json({ error: { code: 'not_found' } }, 404);
  });
}
const posts = (get) => get.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [url, JSON.parse(init.body)]);

// The terminal stream and xterm.js stand-ins: each EventSource opened, and the one terminal drawn.
let streams;
class FakeEvents {
  constructor(url) { this.url = url; this.on = {}; this.readyState = 1; streams.push(this); }
  addEventListener(name, fn) { this.on[name] = fn; }
  emit(name, data) { act(() => { this.on[name]?.({ data: JSON.stringify(data) }); }); }
  close() { this.readyState = 2; }
}
let term, size, observers;
const openTerm = vi.fn(async () => {
  term = { written: [], input: null, fit: () => ({ ...size }), focus() {}, dispose: vi.fn(), write(b) { this.written.push(new TextDecoder().decode(b)); }, onData(fn) { this.input = fn; } };
  return term;
});
const shown = () => term.written.join('');

function Panel(props) {
  const prefs = usePrefs(null);
  return <Prefs.Provider value={prefs}><StartPanel slug="studia__studia-web" ticket="SV-3880" snapshot={SNAP} go={() => {}} Events={FakeEvents} openTerminal={openTerm} {...props} /></Prefs.Provider>;
}
const panel = async (props) => { render(<Panel {...props} />); await act(async () => {}); };
const radio = (group, name) => within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name: new RegExp(name) });

beforeEach(() => {
  streams = []; term = null; size = { cols: 80, rows: 24 }; observers = [];
  globalThis.ResizeObserver = class { constructor(fn) { observers.push(fn); } observe() {} disconnect() {} };
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); delete globalThis.ResizeObserver; localStorage.clear(); });

describe('a skill in a terminal inside Desk', () => {
  it('AC1 a session item starts /desk-ticket in a terminal panel in Desk, and keystrokes reach it', async () => {
    const get = api();
    await panel({ get, kind: 'session' });
    expect(radio('Start from', 'Run /desk-ticket SV-3880').getAttribute('aria-checked')).toBe('true');
    expect(radio('Open in', 'Desk').getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run /desk-ticket SV-3880' })); });
    expect(posts(get)[0]).toEqual(['/api/terminals', { repo: 'studia__studia-web', skill: 'desk-ticket', ticket: 'SV-3880', place: 'desk' }]);
    await waitFor(() => expect(document.querySelector(`[data-terminal-panel="${ID}"]`)).toBeTruthy());
    expect(screen.getByRole('heading', { name: 'SV-3880 · /desk-ticket' })).toBeTruthy();
    await waitFor(() => expect(streams.map((s) => s.url)).toEqual([`/api/events?terminal=${ID}`]));
    streams[0].emit('backfill', { scrollback: btoa('Welcome to Claude Code'), state: 'running', code: null });
    expect(shown()).toContain('Welcome to Claude Code');
    act(() => { term.input('1'); term.input('\r'); });
    await waitFor(() => expect(posts(get).filter(([u]) => u.endsWith('/stdin'))).toEqual([[`/api/terminals/${ID}/stdin`, { data: '1' }], [`/api/terminals/${ID}/stdin`, { data: '\r' }]]));
  });

  it('AC2 resizing the panel reflows the terminal to the new size and the TUI\'s redraw shows', async () => {
    const get = api({ terminals: { available: true, items: [RUNNING] } });
    await panel({ get });
    await waitFor(() => expect(posts(get)).toContainEqual([`/api/terminals/${ID}/resize`, { cols: 80, rows: 24 }]));
    size = { cols: 120, rows: 30 };
    act(() => { for (const fn of observers) fn([]); });
    await waitFor(() => expect(posts(get)).toContainEqual([`/api/terminals/${ID}/resize`, { cols: 120, rows: 30 }]));
    act(() => { for (const fn of observers) fn([]); });
    await new Promise((r) => setTimeout(r, 100));
    expect(posts(get).filter(([u]) => u.endsWith('/resize'))).toHaveLength(2);
    streams[0].emit('data', { data: btoa('\x1b[2Jredrawn at 120') });
    expect(shown()).toContain('redrawn at 120');
  });

  it('AC2 the panel\'s edge resizes it from 420 to 800 wide', async () => {
    await panel({ get: api({ terminals: { available: true, items: [RUNNING] } }) });
    const edge = screen.getByRole('separator', { name: 'Panel width' });
    expect(edge.getAttribute('aria-valuenow')).toBe('560');
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(document.querySelector('[data-start-panel]').style.width).toBe('580px');
    for (let i = 0; i < 20; i++) fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(edge.getAttribute('aria-valuenow')).toBe('800');
  });

  it('AC3 closed and opened again, the same terminal shows with its earlier output', async () => {
    const get = api({ terminals: { available: true, items: [RUNNING] } });
    const onClose = vi.fn();
    await panel({ get, kind: 'session', onClose });
    expect(document.querySelector('[data-start-sheet]')).toBeNull();
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0].emit('backfill', { scrollback: btoa('Which lane? 1. A  2. B'), state: 'running', code: null });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
    expect(posts(get).filter(([u]) => !u.endsWith('/resize'))).toEqual([]);
    cleanup();
    await panel({ get, kind: 'session' });
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(streams[1].url).toBe(`/api/events?terminal=${ID}`);
    streams[1].emit('backfill', { scrollback: btoa('Which lane? 1. A  2. B'), state: 'running', code: null });
    expect(shown()).toBe('Which lane? 1. A  2. B');
    expect(posts(get).filter(([u]) => u === '/api/terminals')).toEqual([]);
  });

  it('AC3 a terminal that exited says so, with Start again', async () => {
    await panel({ get: api({ terminals: { available: true, items: [RUNNING] } }) });
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0].emit('exit', { code: 1, signal: null });
    expect(document.querySelector('[data-exited]').textContent).toContain('Claude stopped unexpectedly (exit 1). Its output is above.');
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(document.querySelector('[data-start-sheet]')).toBeTruthy());
  });

  it('a stream the server refuses shows the terminal as disconnected, with Reconnect', async () => {
    await panel({ get: api({ terminals: { available: true, items: [RUNNING] } }) });
    await waitFor(() => expect(streams).toHaveLength(1));
    act(() => { streams[0].readyState = 2; streams[0].onerror(); });
    expect(document.querySelector('[data-lost]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(streams).toHaveLength(2));
  });

  it('xterm.js failing to load (a build swapped since the window opened) asks for a reload, and kills nothing', async () => {
    const get = api({ terminals: { available: true, items: [RUNNING] } });
    const reload = vi.fn();
    const failing = vi.fn(async () => { throw new Error('Failed to fetch dynamically imported module'); });
    await panel({ get, openTerminal: failing, reload });
    await waitFor(() => expect(document.querySelector('[data-unloaded]')).toBeTruthy());
    expect(screen.getByText('Disconnected')).toBeTruthy();
    expect(streams).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Reload Desk' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(posts(get).filter(([u]) => u.endsWith('/kill'))).toEqual([]);
  });

  it('AC4 with terminals unavailable, Desk is not offered for the skill and Terminal is', async () => {
    const get = api({ terminals: { available: false, items: [] } });
    await panel({ get, kind: 'session' });
    const places = within(screen.getByRole('radiogroup', { name: 'Open in' })).getAllByRole('radio');
    expect(places.map((p) => [p.textContent, p.getAttribute('aria-checked')])).toEqual([['Terminal', 'true']]);
    expect(document.querySelector('[data-no-terminals]').textContent).toBe("Desk's terminals aren't running on this computer, so it opens in Terminal.");
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open in Terminal' })); });
    expect(posts(get)).toEqual([['/api/terminals', { repo: 'studia__studia-web', skill: 'desk-ticket', ticket: 'SV-3880', place: 'terminal' }]]);
    expect(document.querySelector('[data-in-terminal]').textContent).toBe('Opened /desk-ticket SV-3880 in Terminal.');
  });

  it('DS-1985 AC5 when Desk\'s terminal can\'t start claude, the sheet says so and the next press runs it in Terminal', async () => {
    const ok = api();
    const get = vi.fn(async (url, init) => (url === '/api/terminals' && init?.method === 'POST' && JSON.parse(init.body).place === 'desk'
      ? json({ error: { code: 'spawn', message: 'claude did not start; see the daemon log.' } }, 500) : ok(url, init)));
    await panel({ get, kind: 'session' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run /desk-ticket SV-3880' })); });
    expect(screen.getByRole('alert').textContent).toBe("Claude couldn't start in Desk. Choose Open in Terminal to run it there instead.");
    expect(radio('Open in', 'Terminal').getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open in Terminal' })); });
    expect(posts(get).map(([, b]) => b.place)).toEqual(['desk', 'terminal']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('[data-in-terminal]').textContent).toBe('Opened /desk-ticket SV-3880 in Terminal.');
  });

  it('a fresh conversation is still the default for any other item, with Desk (chat) as before', async () => {
    await panel({ get: api() });
    expect(radio('Start from', "Fresh, with the ticket's briefing").getAttribute('aria-checked')).toBe('true');
    expect(within(screen.getByRole('radiogroup', { name: 'Open in' })).getAllByRole('radio').map((p) => p.textContent)).toEqual(['Desk (chat)', 'Terminal', 'Phone']);
  });
});
