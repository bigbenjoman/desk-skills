import { useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { blockedIn, useConnection, Writes } from './connection.jsx';
import { client, restoreSaved, SNAPSHOT_KEY } from './resources.js';
import { WriteButton } from './system.jsx';
import { json, memoryStore } from './test-server.js';

// A fixture token, which the stub server puts in the text and fields of its sign-in refusal: none of it
// may reach the page.
const TOKEN = ['tok', 'c3'.repeat(30)].join('');
const AT = new Date(2026, 10, 22, 10, 6).toISOString();

// A desk-ui server the window talks to, which can stop, refuse the window's sign-in, or report desk missing.
function stubServer() {
  const s = {
    mode: 'up', streams: [], posts: [],
    setup: { installed: true, checkout: '~/studia/desk-skills', repos: 1, found: [] },
    snapshot: { at: AT, rev: 1 },
  };
  s.get = vi.fn(async (url, opts = {}) => {
    if (s.mode === 'down') throw new TypeError('Failed to fetch');
    if (s.mode === 'refused') return json({ error: { code: 'unauthorized', message: `Not signed in. ${TOKEN}`, token: TOKEN } }, 401);
    if (url === '/api/setup') return json(s.setup);
    if (url === '/api/snapshot') return s.mode === 'no-data' ? json({ error: { code: 'read' } }, 500) : json(s.snapshot);
    if (url === '/api/terminal' && opts.method === 'POST') { s.posts.push(JSON.parse(opts.body)); return json({ opened: JSON.parse(opts.body).folder }); }
    return json({ error: { code: 'not_found' } }, 404);
  });
  s.Events = class {
    // A stream opens, as EventSource does once the server answers it, unless the server refuses it.
    constructor(url) {
      this.url = url; this.on = {}; this.closed = false; s.streams.push(this);
      queueMicrotask(() => { if (s.mode === 'no-data') this.onerror?.(); else this.onopen?.(); });
    }
    addEventListener(name, f) { this.on[name] = f; }
    close() { this.closed = true; }
  };
  // The server stops: the open stream errors, as EventSource does when its connection drops.
  s.drop = () => act(() => { for (const es of s.streams) if (!es.closed) es.onerror?.(); });
  s.stop = () => { s.mode = 'down'; s.drop(); };
  s.deps = { get: s.get, Events: s.Events, tickMs: 20 };
  return s;
}

const consoleLines = [];
beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  for (const level of ['log', 'warn', 'error', 'info']) vi.spyOn(console, level).mockImplementation((...a) => { consoleLines.push(a.map(String).join(' ')); });
});
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); consoleLines.length = 0; vi.restoreAllMocks(); });

const body = () => document.body.textContent;

// An action button under the window's write rule, as the app frame's buttons will sit around the body.
function Frame({ deps }) {
  const c = useConnection(deps);
  return (
    <Writes.Provider value={blockedIn(c.view)}>
      <p data-testid="view">{c.view}</p>
      <WriteButton>Answer</WriteButton>
      <button type="button" onClick={c.retry}>Retry</button>
    </Writes.Provider>
  );
}
const view = () => screen.getByTestId('view').textContent;

describe('the server stops answering', () => {
  it('AC1 shows the server-down body with the copy it holds, the command, and the retry countdown', async () => {
    const s = stubServer();
    render(<App deps={s.deps} />);
    expect(await screen.findByText('As of 10:06')).toBeTruthy();
    s.stop();
    expect(await screen.findByText("Desk can't reach its local server")).toBeTruthy();
    expect(body()).toContain("You're looking at the copy from 10:06.");
    expect(screen.getByText('launchctl kickstart -k gui/$(id -u)/com.desk-skills.ui')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy launchctl kickstart -k gui/$(id -u)/com.desk-skills.ui' })).toBeTruthy();
    expect(screen.getByText('Trying again in 5 s… (attempt 1)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try now' })).toBeTruthy();
    // The countdown runs out and it tries again: still down, so the next attempt.
    expect(await screen.findByText('Trying again in 5 s… (attempt 2)')).toBeTruthy();
  });

  it('AC1 a reload with the server stopped shows the copy kept from before', async () => {
    // A reload as the page has one: the first window saves its snapshot on its own timer, nothing runs as
    // it goes, and the next window starts with nothing held but what it restores from the saved copy.
    const store = memoryStore();
    const first = await restoreSaved({ c: client, store, writeMs: 0 });
    const s = stubServer();
    render(<App deps={s.deps} />);
    await screen.findByText('As of 10:06');
    await waitFor(() => expect(store.s.has(JSON.stringify([SNAPSHOT_KEY]))).toBe(true), { timeout: 3000 });
    first.stop();
    cleanup();
    client.clear();
    s.mode = 'down';
    const next = await restoreSaved({ c: client, store, writeMs: 0, waitMs: 1000 });
    next.stop();
    render(<App deps={s.deps} />);
    expect(await screen.findByText("Desk can't reach its local server")).toBeTruthy();
    expect(body()).toContain("You're looking at the copy from 10:06.");
  });

  it('AC1 Copy puts the command on the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const s = stubServer();
    s.mode = 'down';
    render(<App deps={s.deps} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Copy launchctl/ }));
    expect(writeText).toHaveBeenCalledWith('launchctl kickstart -k gui/$(id -u)/com.desk-skills.ui');
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  it('AC2 every action button is off, with the tooltip, until the server is back', async () => {
    const s = stubServer();
    render(<Frame deps={s.deps} />);
    await waitFor(() => expect(view()).toBe('app'));
    const answer = screen.getByRole('button', { name: 'Answer' });
    expect([answer.disabled, answer.parentElement.title]).toEqual([false, '']);
    s.stop();
    await waitFor(() => expect(view()).toBe('unreachable'));
    expect([answer.disabled, answer.parentElement.title]).toEqual([true, "Can't change anything until the server is back."]);
    s.mode = 'up';
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(answer.disabled).toBe(false));
  });

  it('AC3 when the server answers again the body goes and the reconnect toast shows', async () => {
    const s = stubServer();
    render(<App deps={s.deps} />);
    await screen.findByText('As of 10:06');
    s.stop();
    await screen.findByText("Desk can't reach its local server");
    s.mode = 'up';
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
    expect(await screen.findByText('Reconnected. Showing live data.')).toBeTruthy();
    expect(screen.queryByText("Desk can't reach its local server")).toBeNull();
    expect(screen.getByText('As of 10:06')).toBeTruthy();
  });

  it('AC3 the toast also shows after Desk.app reloads the window for a restarted server', async () => {
    const s = stubServer();
    s.mode = 'down';
    render(<App deps={s.deps} />);
    await screen.findByText("Desk can't reach its local server");
    cleanup();
    s.mode = 'up';
    render(<App deps={s.deps} />);
    expect(await screen.findByText('Reconnected. Showing live data.')).toBeTruthy();
  });

  it('a server answering without its data is not reconnected, and is not asked again in a loop', async () => {
    const s = stubServer();
    s.mode = 'down';
    render(<App deps={s.deps} />);
    await screen.findByText("Desk can't reach its local server");
    s.mode = 'no-data'; // setup answers, the snapshot and the stream fail
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
    await waitFor(() => expect(s.streams.at(-1)?.closed).toBe(true));
    const looks = s.get.mock.calls.filter(([u]) => u === '/api/setup').length;
    await new Promise((r) => setTimeout(r, 60)); // three ticks: well inside the retry wait
    expect(s.get.mock.calls.filter(([u]) => u === '/api/setup').length).toBe(looks);
    expect(screen.queryByText('Reconnected. Showing live data.')).toBeNull();
    s.mode = 'up';
    expect(await screen.findByText('Reconnected. Showing live data.')).toBeTruthy();
  });
});

describe('the window is not signed in', () => {
  it('AC4 says so, with the install command for this checkout', async () => {
    const s = stubServer();
    render(<App deps={s.deps} />);
    await screen.findByText('As of 10:06');
    s.mode = 'refused'; // the server forgot this window's session: the stream drops, the next request is refused
    s.drop();
    expect(await screen.findByText("This window isn't signed in to Desk")).toBeTruthy();
    expect(screen.getByText("Re-run install.sh in Terminal. It writes Desk's sign-in again, and this window signs in by itself.")).toBeTruthy();
    expect(screen.getByText('cd ~/studia/desk-skills && ./install.sh')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy cd ~/studia/desk-skills && ./install.sh' })).toBeTruthy();
  });

  it('AC4 a checkout whose path has a space or a quote is quoted in the command, ~ still outside', async () => {
    const s = stubServer();
    s.setup = { ...s.setup, checkout: "~/Code/Ben's desk" };
    render(<App deps={s.deps} />);
    await screen.findByText('As of 10:06');
    s.mode = 'refused';
    s.drop();
    expect(await screen.findByText("cd ~/'Code/Ben'\\''s desk' && ./install.sh")).toBeTruthy();
  });

  it('AC5 no part of the token reaches the page, its tooltips or the console', async () => {
    const s = stubServer();
    s.mode = 'refused';
    render(<><App deps={s.deps} /><Frame deps={s.deps} /></>);
    await screen.findByText("This window isn't signed in to Desk");
    await waitFor(() => expect(view()).toBe('signed-out'));
    expect(screen.getByRole('button', { name: 'Answer' }).parentElement.title).toBe('Sign in first: re-run install.sh in Terminal.');
    const seen = [document.documentElement.outerHTML, ...[...document.querySelectorAll('[title]')].map((e) => e.title), ...consoleLines].join('\n');
    for (let i = 0; i + 8 <= TOKEN.length; i += 4) expect(seen).not.toContain(TOKEN.slice(i, i + 8));
  });
});

describe('desk is not set up', () => {
  it('AC7 desk missing: says so, with the clone and install command', async () => {
    const s = stubServer();
    s.setup = { installed: false, checkout: null, repos: 0, found: [] };
    render(<App deps={s.deps} />);
    expect(await screen.findByText("Desk isn't installed on this Mac yet.")).toBeTruthy();
    expect(screen.getByText('Install it, then reopen this window.')).toBeTruthy();
    expect(screen.getByText('git clone https://github.com/bigbenjoman/desk-skills && cd desk-skills && ./install.sh')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Copy git clone/ })).toBeTruthy();
  });

  it('AC8 no repo configured: lists each git repo with Set up', async () => {
    const s = stubServer();
    s.setup = { installed: true, checkout: '~/studia/desk-skills', repos: 0,
      found: [{ name: 'desk-skills', path: '~/studia/desk-skills' }, { name: 'studia-web', path: '~/studia/studia-web' }] };
    render(<App deps={s.deps} />);
    expect(await screen.findByText('Set up desk in your first repo')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Set up / }).map((b) => b.textContent)).toEqual(['Set up', 'Set up']);
    expect(screen.getByText('~/studia/studia-web')).toBeTruthy();
    expect(screen.getByText('Desk only acts in repos you set up.')).toBeTruthy();
  });

  it('AC9 Set up on studia-web asks the server to open Terminal there', async () => {
    const s = stubServer();
    s.setup = { installed: true, checkout: null, repos: 0, found: [{ name: 'studia-web', path: '~/studia/studia-web' }] };
    render(<App deps={s.deps} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up studia-web' }));
    expect(await screen.findByText(/Terminal is running \/desk-setup in studia-web/)).toBeTruthy();
    expect(s.posts).toEqual([{ folder: 'studia-web' }]);
  });

  it('a repo set up from the list ends the list', async () => {
    const s = stubServer();
    s.setup = { installed: true, checkout: null, repos: 0, found: [{ name: 'studia-web', path: '~/studia/studia-web' }] };
    render(<App deps={s.deps} />);
    await screen.findByText('Set up desk in your first repo');
    s.setup = { ...s.setup, repos: 1, found: [] };
    // A repo just set up has no batch yet: the server says so in `home`, as one more no_batch repo.
    act(() => { s.streams.at(-1).on.home?.({ data: '{"no_batch":[{"slug":"studia-web"}]}' }); });
    expect(await screen.findByText('As of 10:06')).toBeTruthy();
  });
});

// The frame stays around the server-down card. Two stand-in screens, each drawing the copy it was given.
const PAGE = (name) => ({ snapshot }) => <p>{name} page as of {snapshot?.at ? 'the copy' : 'nothing'}</p>;
const PAGES = { inbox: PAGE('Inbox'), workers: PAGE('Workers') };
const CARD = "Desk can't reach its local server";

// A stand-in screen that reads the server when it opens, as Inbox and Workers do.
function Reads({ get }) {
  const [text, setText] = useState('reading');
  useEffect(() => {
    get('/api/health').then((r) => r.json()).then((b) => setText(`Health says ${b.says}`), () => setText('Health read failed'));
  }, [get]);
  return <p>{text}</p>;
}

describe('DS-1009 the frame around the server-down card', () => {
  beforeEach(() => { window.innerWidth = 1440; });
  afterEach(() => { window.innerWidth = 1024; });
  const nav = () => document.querySelector('nav[aria-label="Desk"]');
  const item = (name) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

  it('AC1 the title bar and sidebar stay, the sidebar kept at full contrast (DS-1732 AC5) and still navigable to pages already loaded', async () => {
    const s = stubServer();
    render(<App deps={{ ...s.deps, routes: PAGES }} />);
    await screen.findByText('As of 10:06');
    fireEvent.click(item('Inbox'));
    expect(await screen.findByText('Inbox page as of the copy')).toBeTruthy();
    expect(nav().hasAttribute('data-kept')).toBe(false);

    s.stop();
    await screen.findByText(CARD);
    expect(document.querySelector('[data-page-title]').textContent).toBe('Inbox');
    expect(nav().hasAttribute('data-kept')).toBe(true);
    expect(nav().className).not.toMatch(/opacity-/);
    expect(screen.queryByText('Inbox page as of the copy')).toBeNull();
    // Workers was never loaded: nothing is kept to show, so it stays shut, and saying so.
    expect([item('Workers').disabled, item('Workers').title]).toEqual([true, 'Opens once the server is back']);
    expect(item('Inbox').disabled).toBe(false);

    // Inbox was: it draws from the copy kept, under the card's state as a banner.
    fireEvent.click(item('Inbox'));
    expect(await screen.findByText('Inbox page as of the copy')).toBeTruthy();
    const banner = document.querySelector('[data-banner="unreachable"]');
    expect(banner.textContent).toContain("Desk can't reach its local server. You're looking at the copy from 10:06.");
    expect(banner.textContent).toMatch(/Trying again( in \d+ s)?… \(attempt \d+\)/);
    expect(screen.queryByRole('heading', { name: CARD })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the fix' }));
    expect(await screen.findByRole('heading', { name: CARD })).toBeTruthy();

    // Back up: the sidebar is whole again and every page opens.
    s.mode = 'up';
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
    expect(await screen.findByText('Reconnected. Showing live data.')).toBeTruthy();
    expect(nav().hasAttribute('data-kept')).toBe(false);
    fireEvent.click(item('Workers'));
    expect(await screen.findByText('Workers page as of the copy')).toBeTruthy();
  });

  it('Cmd-[ to a visit kept from before a reload, never loaded in this window, leaves the card and page where they are', async () => {
    const visit = (path) => ({ path, values: {}, places: {} });
    sessionStorage.setItem('desk:kept:history', JSON.stringify({ entries: [visit('/workers'), visit('/inbox')], index: 1 }));
    const s = stubServer();
    render(<App deps={{ ...s.deps, routes: PAGES }} />);
    expect(await screen.findByText('Inbox page as of the copy')).toBeTruthy();
    s.stop();
    await screen.findByText(CARD);
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    expect(document.querySelector('[data-page-title]').textContent).toBe('Inbox');
    expect(screen.getByRole('heading', { name: CARD })).toBeTruthy();
    expect(screen.queryByText(/^Workers page/)).toBeNull();
  });

  it('AC1 in Compact the rail stays, at full contrast, with the same pages open and shut', async () => {
    window.innerWidth = 1024;
    const s = stubServer();
    s.mode = 'down';
    render(<App deps={{ ...s.deps, routes: PAGES }} />);
    await screen.findByText(CARD);
    expect(nav().hasAttribute('data-rail')).toBe(true);
    expect(nav().hasAttribute('data-kept')).toBe(true);
    expect(nav().className).not.toMatch(/opacity-/);
    // Nothing loaded yet this window: every page stays shut, and the card stays.
    expect(['Inbox', 'Workers'].map((n) => screen.getByRole('button', { name: n }).disabled)).toEqual([true, true]);
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    expect(screen.getByRole('heading', { name: CARD })).toBeTruthy();
  });

  it('AC1 a page that reads the server opens again with what it last read, and a link to a page never loaded stays shut', async () => {
    const s = stubServer();
    let says = 'all well';
    const get = async (url, opts) => (url === '/api/health' && s.mode !== 'down' ? json({ says }) : s.get(url, opts));
    let link = null;
    const desk = { onDeepLink: (fn) => { link = fn; } };
    render(<App deps={{ ...s.deps, get, desk, routes: { ...PAGES, health: Reads } }} />);
    await screen.findByText('As of 10:06');
    fireEvent.click(item('Health'));
    expect(await screen.findByText('Health says all well')).toBeTruthy();

    s.stop();
    await screen.findByText(CARD);
    fireEvent.click(item('Health'));
    expect(await screen.findByText('Health says all well')).toBeTruthy();
    expect(screen.queryByText('Health read failed')).toBeNull();

    // A desk:// link to Workers, never loaded, leaves the window where it is.
    act(() => link('/workers'));
    expect(screen.queryByText(/^Workers page/)).toBeNull();
    expect(screen.getByText('Health says all well')).toBeTruthy();

    // Back up: the page reads live again, not the copy it was drawn from.
    says = 'back';
    s.mode = 'up';
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
    expect(await screen.findByText('Health says back')).toBeTruthy();
  });

  it('AC1 a screen loaded only at one of its pages opens at that page from its sidebar item', async () => {
    const s = stubServer();
    let link = null;
    render(<App deps={{ ...s.deps, desk: { onDeepLink: (fn) => { link = fn; } }, routes: PAGES }} />);
    await screen.findByText('As of 10:06');
    act(() => link('/workers/w1'));
    expect(await screen.findByText('Workers page as of the copy')).toBeTruthy();

    s.stop();
    await screen.findByText(CARD);
    expect(item('Workers').disabled).toBe(false);
    fireEvent.click(item('Workers'));
    expect(await screen.findByText('Workers page as of the copy')).toBeTruthy();
    expect(item('Workers').getAttribute('aria-current')).toBe('page');
  });
});
