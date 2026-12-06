import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Prefs, usePrefs } from './color-scheme.js';
import { Conversations, StartSheet, grouped } from './conversations.jsx';
import { Settings } from './settings.jsx';
import { stubServer, json } from './test-server.js';

// Sunday 29 November 2026, 10:00 local; the default's 7-day window resets Tuesday 1 December at 08:00.
const NOW = new Date(2026, 10, 29, 10, 0).getTime();
const RESET = new Date(2026, 11, 1, 8, 0).getTime();
const reading = (d7) => ({ five_hour: { pct: 30, resets_at: NOW + 3600000 }, seven_day: { pct: d7, resets_at: RESET }, at: NOW - 60000, none: [] });
const sub = (name, email, more = {}) => ({ name, email, label: email, is_default: false, is_fallback: false, off: false, pinned: [], reading: reading(12), limit: null, ...more });

// desk-skills follows the default, ben@studia.example; studia-web is pinned to work-2, ops@studia.example;
// work-3 is off. With `limited`, the default is at its 7-day limit until Tue 08:00.
function snapshot({ limited = false, cap = 30 } = {}) {
  return {
    at: new Date(NOW).toISOString(), rev: 1, needs_you: { count: 0, put_off: 0, oldest_at: null }, machine: { running: 30, cap, room: 0, avail_gib: 20 },
    repos: [{ slug: 'studia__desk-skills', name: 'desk-skills' }, { slug: 'studia__studia-web', name: 'studia-web' }], no_batch: [], tickets: {},
    subscriptions: {
      claude: [sub('default', 'ben@studia.example', { is_default: true, reading: reading(limited ? 100 : 40), limit: limited ? { type: 'seven_day', at: RESET } : null }),
        sub('work-2', 'ops@studia.example', { pinned: ['studia-web'] }), sub('work-3', 'ben@personal.example', { off: true, reading: null })],
      codex: [], repos: [
        { slug: 'studia__desk-skills', name: 'desk-skills', email: 'ben@studia.example', source: 'default', known: true, on: 'default', workers: 0, ready: 3 },
        { slug: 'studia__studia-web', name: 'studia-web', email: 'ops@studia.example', source: 'row', known: true, on: 'work-2', workers: 30, ready: 0 },
      ], waiting: [], probe_every_ms: 300000,
    },
  };
}

const PLAN = { folder: '~/studia/studia-web/.worktrees/SV-3844', copy: false, branch: null, busy: null, worker: false, parked: false };
// The session API: GET /api/sessions/start answers `plan`, POST /api/sessions starts one.
function api({ plan = PLAN, items = [], started = { id: 'a'.repeat(32), subscription: 'ops@studia.example', state: 'waiting' }, status = 201 } = {}) {
  return vi.fn(async (url, init) => {
    if (url.startsWith('/api/sessions/start?')) return json(plan);
    if (url === '/api/sessions' && init?.method === 'POST') return json(status === 201 ? started : { error: { code: 'usage_limit', message: 'At its limit, so nothing started.' } }, status);
    if (url === '/api/sessions') return json({ items });
    return json({ error: { code: 'not_found' } }, 404);
  });
}
const posts = (get) => get.mock.calls.filter(([, init]) => init?.method === 'POST');

function Sheet({ slug, ticket, snap = snapshot(), get, bridge = null, onClose = () => {}, onStarted = () => {} }) {
  const prefs = usePrefs(bridge);
  return <Prefs.Provider value={prefs}><StartSheet slug={slug} ticket={ticket} snapshot={snap} get={get} onClose={onClose} onStarted={onStarted} /></Prefs.Provider>;
}
const sheet = async (props) => { render(<Sheet {...props} />); await act(async () => {}); };
const radio = (group, name) => within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name: new RegExp(name) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); });

describe('the Start sheet', () => {
  it('AC1 starts a conversation with every slot taken, and says it takes none of them', async () => {
    const get = api();
    const onStarted = vi.fn();
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get, onStarted });
    expect(document.querySelector('[data-capacity]').textContent).toBe("Not counted in the machine's 30 worker slots. Uses work-2's usage window.");
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start conversation' })); });
    expect(posts(get).map(([url, init]) => [url, JSON.parse(init.body)])).toEqual([['/api/sessions', { purpose: 'ticket', repo: 'studia__studia-web', ticket: 'SV-3844', mode: 'chat' }]]);
    expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ id: 'a'.repeat(32) }));
  });

  it('AC2 at the repo\'s limit, offers another subscription for this conversation, recommended, the off one disabled, or waiting', async () => {
    await sheet({ slug: 'studia__desk-skills', ticket: 'DS-563', snap: snapshot({ limited: true }), get: api() });
    expect(document.querySelector('[data-limit]').textContent).toBe('desk-skills’ subscription is at its limitdefault · ben@studia.example · 7d 100% · resets Tue 08:00, in 1d 22h.');
    const work2 = radio('Run this conversation on', 'work-2 · ops@studia.example');
    expect(work2.getAttribute('aria-checked')).toBe('true');
    expect(within(work2).getByText('Recommended')).toBeTruthy();
    expect(within(work2).getByText('This conversation only. desk-skills stays on the default, and its workers still wait for Tue 08:00.')).toBeTruthy();
    const work3 = radio('Run this conversation on', 'work-3 · ben@personal.example');
    expect(work3.getAttribute('aria-disabled')).toBe('true');
    expect(within(work3).getByText('Off: desk won’t pick it for new work.')).toBeTruthy();
    expect(radio('Run this conversation on', 'Wait for the reset')).toBeTruthy();
    fireEvent.click(work3);
    expect(work3.getAttribute('aria-checked')).toBe('false');
  });

  it('AC3 starting on work-2 sends that subscription for this conversation only, and nothing about the repo\'s own', async () => {
    const get = api();
    await sheet({ slug: 'studia__desk-skills', ticket: 'DS-563', snap: snapshot({ limited: true }), get });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start on ops@studia.example' })); });
    expect(posts(get).map(([url, init]) => [url, JSON.parse(init.body)])).toEqual([['/api/sessions', { purpose: 'ticket', repo: 'studia__desk-skills', ticket: 'DS-563', mode: 'chat', login: 'ops@studia.example' }]]);
    expect(get.mock.calls.every(([url]) => url.startsWith('/api/sessions'))).toBe(true);
  });

  it('AC3 waiting for the reset starts nothing', async () => {
    const get = api();
    await sheet({ slug: 'studia__desk-skills', ticket: 'DS-563', snap: snapshot({ limited: true }), get });
    fireEvent.click(radio('Run this conversation on', 'Wait for the reset'));
    expect(screen.getByRole('button', { name: 'Start after Tue 08:00' }).disabled).toBe(true);
    expect(posts(get)).toEqual([]);
  });

  it('AC4 below its limit, the subscription is one read-only line and no other is offered', async () => {
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get: api() });
    const line = document.querySelector('[data-runs-on]');
    expect(`${line.previousElementSibling.textContent} ${line.textContent}`).toBe('Runs on work-2 · ops@studia.example · studia-web’s subscription · 7d 12%');
    expect(screen.queryByRole('radiogroup', { name: 'Run this conversation on' })).toBeNull();
    expect(screen.queryByText(/ben@personal\.example/)).toBeNull();
  });

  it('AC5 with a worker in the worktree, says it starts in a fresh copy', async () => {
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get: api({ plan: { ...PLAN, folder: '~/studia/studia-web', copy: true, busy: 'worker', branch: 'main', worker: true } }) });
    expect(document.querySelector('[data-where]').textContent).toBe('A worker is using this folder, so the conversation starts in a fresh copy: ~/studia/studia-web (main).');
  });

  it('AC6 with the worker still running, Continue the worker\'s session is disabled and says why', async () => {
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get: api({ plan: { ...PLAN, worker: true } }) });
    const cont = radio('Start from', "Continue the worker's session");
    expect(cont.getAttribute('aria-disabled')).toBe('true');
    expect(within(cont).getByText('The worker is still running. You can start fresh or wait until it stops.')).toBeTruthy();
    fireEvent.click(cont);
    expect(radio('Start from', "Fresh, with the ticket's briefing").getAttribute('aria-checked')).toBe('true');
  });

  it('AC6 at the repo\'s limit too, Continue the worker\'s session is disabled and says why', async () => {
    await sheet({ slug: 'studia__desk-skills', ticket: 'DS-563', snap: snapshot({ limited: true }), get: api({ plan: { ...PLAN, worker: true } }) });
    const cont = radio('Start from', "Continue the worker's session");
    expect([cont.getAttribute('aria-disabled'), within(cont).getByText('The worker is still running. You can start fresh or wait until it stops.') != null]).toEqual(['true', true]);
  });

  it('AC8 Keep reading closes it and starts nothing', async () => {
    const get = api();
    const onClose = vi.fn();
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get, onClose });
    fireEvent.click(screen.getByRole('button', { name: 'Keep reading' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(posts(get)).toEqual([]);
  });

  it('AC9 with Default place for conversations set to Terminal, Open in is preset to Terminal', async () => {
    const bridge = { prefs: vi.fn(async () => ({ conversations: 'terminal' })), setPref: vi.fn() };
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get: api(), bridge });
    expect(radio('Open in', 'Terminal').getAttribute('aria-checked')).toBe('true');
    expect(radio('Open in', 'Desk').getAttribute('aria-checked')).toBe('false');
  });

  it('at the limit, a subscription not signed in here is neither recommended nor startable', async () => {
    const snap = snapshot({ limited: true });
    snap.subscriptions.claude.push(sub('work-4', 'spare@studia.example', { reading: reading(3) }));
    await sheet({ slug: 'studia__desk-skills', ticket: 'DS-563', snap, get: api({ plan: { ...PLAN, startable: ['default', 'work-2'] } }) });
    const work4 = radio('Run this conversation on', 'work-4 · spare@studia.example');
    expect([work4.getAttribute('aria-disabled'), within(work4).getByText('Not signed in on this computer.') != null]).toEqual(['true', true]);
    expect(within(radio('Run this conversation on', 'work-2 · ops@studia.example')).getByText('Recommended')).toBeTruthy();
  });

  it('at the limit, Open in and the worker-slot line still show, and Terminal keeps Start off', async () => {
    const bridge = { prefs: vi.fn(async () => ({ conversations: 'terminal' })), setPref: vi.fn() };
    await sheet({ slug: 'studia__desk-skills', ticket: 'DS-563', snap: snapshot({ limited: true }), get: api(), bridge });
    expect(radio('Open in', 'Terminal').getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('[data-capacity]').textContent).toBe("Not counted in the machine's 30 worker slots. Uses work-2's usage window.");
    expect(screen.getByRole('button', { name: 'Start on ops@studia.example' }).disabled).toBe(true);
  });

  it('a limit whose window desk could not tell names no window', async () => {
    const snap = snapshot({ limited: true });
    snap.subscriptions.claude[0].limit = { type: 'unknown', at: null };
    await sheet({ slug: 'studia__desk-skills', ticket: 'DS-563', snap, get: api() });
    expect(document.querySelector('[data-limit]').textContent).toBe('desk-skills’ subscription is at its limitdefault · ben@studia.example · window not known.');
  });

  it('a fresh copy says where it is made', async () => {
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get: api({ plan: { ...PLAN, folder: '~/studia/studia-web', copy: true, copies: '~/.desk-autopilot/ui/copies', busy: 'worker', branch: 'feat/SV-3844', worker: true } }) });
    expect(document.querySelector('[data-copies]').textContent).toBe('The copy is made in ~/.desk-autopilot/ui/copies and removed when the conversation ends.');
  });

  it('a refusal from the server is shown as written, and the sheet stays', async () => {
    await sheet({ slug: 'studia__studia-web', ticket: 'SV-3844', get: api({ status: 429 }) });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start conversation' })); });
    expect(screen.getByRole('alert').textContent).toBe('At its limit, so nothing started.');
    expect(screen.getByRole('button', { name: 'Start conversation' }).disabled).toBe(false);
  });
});

describe('Settings · App', () => {
  it('AC10 Default place for conversations saves Terminal in the app\'s own preferences, and runs no desk command', async () => {
    const bridge = { prefs: vi.fn(async () => ({})), setPref: vi.fn(async (k, v) => ({ [k]: v })) };
    const get = vi.fn(() => new Promise(() => {}));
    function Harness() { const prefs = usePrefs(bridge); return <Prefs.Provider value={prefs}><Settings path="/settings/app" go={() => {}} get={get} routes={{}} /></Prefs.Provider>; }
    render(<Harness />);
    await act(async () => {});
    const place = screen.getByRole('radiogroup', { name: 'Default place for conversations' });
    expect(within(place).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Desk', 'Terminal', 'iTerm']);
    await act(async () => { fireEvent.click(within(place).getByRole('radio', { name: 'Terminal' })); });
    expect(bridge.setPref).toHaveBeenLastCalledWith('conversations', 'terminal');
    expect(get.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
  });
});

describe('the Conversations list', () => {
  const at = (h, m = 0, day = 29) => new Date(2026, 10, day, h, m).toISOString();
  const ITEMS = [
    { id: '1'.repeat(32), repo: 'studia__desk-skills', ticket: 'DS-606', state: 'ended', startedAt: at(9), lastActiveAt: at(9, 40), endedAt: at(9, 40) },
    { id: '2'.repeat(32), repo: 'studia__studia-web', ticket: 'SV-3844', state: 'waiting', startedAt: at(9, 48), lastActiveAt: at(9, 55), endedAt: null },
    { id: '3'.repeat(32), repo: 'studia__desk-skills', ticket: 'DS-500', state: 'ended', startedAt: at(9, 0, 27), lastActiveAt: at(10, 0, 27), endedAt: at(10, 0, 27) },
  ];

  it('AC11 ⌘4 opens Conversations: live first, then ended today, then earlier, and the sidebar lists Conversations ⌘4', async () => {
    window.innerWidth = 1440;
    const s = stubServer(snapshot());
    const base = s.get.getMockImplementation();
    s.get.mockImplementation(async (url, init) => (url === '/api/sessions' ? json({ items: ITEMS }) : base(url, init)));
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: { inbox: () => <p>Inbox page</p>, conversations: Conversations } }} />);
    // The window opens on `/`, the frame's holder, as frame.test.jsx's do.
    await screen.findByText(/^As of /);
    const item = screen.getByRole('button', { name: /^Conversations/ });
    expect(item.title).toBe('Conversations ⌘4');
    await act(async () => { fireEvent.keyDown(window, { key: '4', metaKey: true }); });
    const nav = await screen.findByRole('navigation', { name: 'Conversations' });
    expect([...nav.querySelectorAll('section')].map((g) => [g.getAttribute('aria-label'), [...g.querySelectorAll('[data-conversation]')].map((b) => b.textContent)]))
      .toEqual([['Live', ['●SV-3844 · studia-web · Your turn · 12m']], ['Ended today', ['✓DS-606 · desk-skills · ended 09:40']], ['Earlier', ['✓DS-500 · desk-skills · ended 27 Nov 10:00']]]);
  });

  it('orders each group newest first', () => {
    const g = grouped([...ITEMS, { ...ITEMS[1], id: '4'.repeat(32), startedAt: at(9, 50) }], NOW);
    expect(g.live.map((c) => c.id[0])).toEqual(['4', '2']);
  });
});
