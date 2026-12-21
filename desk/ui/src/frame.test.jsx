import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { json, stubServer as stubWith } from './test-server.js';

const AT = new Date(2026, 10, 26, 10, 8).toISOString();
const repo = (name, more = {}) => ({ id: `owner__${name}`, slug: `owner__${name}`, name, error: null, running: 0, needs_you: 0,
  batches: [], production_broken: [], jira_browse: null, ...more });
const JIRA = 'https://jira.example.net/browse/';

// The snapshot the server gives: four repos, one with the named batch DS-631; 25 need Ben; 7 workers.
const fixture = () => ({
  at: AT, rev: 1,
  needs_you: { count: 25, put_off: 0, oldest_at: new Date(Date.now() - ((12 * 24 + 14) * 60 + 5) * 60000).toISOString() },
  machine: { running: 7, cap: 30, room: 7, avail_gib: 27.5 },
  repos: [
    repo('desk-skills', { slug: 'bigbenjoman__desk-skills', id: 'bigbenjoman__desk-skills', running: 4,
      batches: [{ id: 'bigbenjoman__desk-skills:DS-631', name: 'desk-skills:DS-631', running: 0, needs_you: 0 }] }),
    repo('studia-web', { needs_you: 14, jira_browse: JIRA }),
    repo('studia-zendesk', { needs_you: 5 }),
    repo('ai-agents', { needs_you: 6, running: 3 }),
  ],
  no_batch: [], tickets: {},
});

// A desk-ui server with a stream the test drives: `send(event, data)` is the server emitting a change.
const stubServer = (snapshot = fixture()) => stubWith(snapshot);

const page = (name) => () => <p>{name} page</p>;
const SOME = { inbox: page('Inbox'), workers: page('Workers') };

async function open({ routes = SOME, snapshot, width = 1440 } = {}) {
  window.innerWidth = width;
  const s = stubServer(snapshot);
  render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes }} />);
  await screen.findByText(/^As of /);
  return s;
}
const nav = () => screen.getByRole('navigation', { name: 'Desk' });
const banners = () => [...document.querySelectorAll('[data-banner]')];
const cmd = (key) => act(() => { fireEvent.keyDown(window, { key, metaKey: true }); });

beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
});
afterEach(() => { cleanup(); delete window.desk; });

describe("Desk.app's shell features, from the window (DS-734)", () => {
  // Desk.app's bridge: the badge it was sent, and the popover's deep link as the shell delivers it.
  const bridge = () => { const b = { badges: [], link: null }; b.badge = vi.fn(async (n) => { b.badges.push(n); return true; }); b.onDeepLink = (fn) => { b.link = fn; }; return b; };

  it('AC10 sends the Dock badge the needs-you count, and each new count as it changes', async () => {
    const desk = bridge();
    const s = stubServer();
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: SOME, desk }} />);
    await screen.findByText(/^As of /);
    // The badge is sent from an effect, which can run after the text shows.
    await waitFor(() => expect(desk.badges).toEqual([25]));
    s.send('home', { ...fixture(), needs_you: { count: 24, put_off: 0, oldest_at: null } });
    s.send('home', { ...fixture(), needs_you: { count: 0, put_off: 0, oldest_at: null } });
    expect(desk.badges).toEqual([25, 24, 0]);
  });

  it('AC7 a deep link from the popover opens its screen', async () => {
    const desk = bridge();
    const s = stubServer();
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: SOME, desk }} />);
    await screen.findByText(/^As of /);
    act(() => desk.link('/inbox/studia-web%20SV-3844'));
    expect(await screen.findByText('Inbox page')).toBeTruthy();
    act(() => desk.link('https://evil.example/'));
    expect(screen.getByText('Inbox page')).toBeTruthy();
  });

  it('AC6 keeps when the Mac went offline, for the popover, and forgets it once back', async () => {
    await open();
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(Number(localStorage.getItem('desk:offline-since'))).toBeGreaterThan(Date.now() - 5000);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(localStorage.getItem('desk:offline-since')).toBeNull();
  });
});

describe('DS-735 a desk:// link opens its screen', () => {
  it('opens the ticket page a link names, and the Inbox for a screen Desk does not have yet', async () => {
    const links = [];
    window.desk = { onDeepLink: vi.fn((fn) => links.push(fn)) };
    await open({ routes: { inbox: page('Inbox'), ticket: ({ path }) => <p>Ticket {path}</p> } });
    expect(window.desk.onDeepLink).toHaveBeenCalledTimes(1);
    act(() => links[0]('/t/desk-skills/DS-676'));
    expect(screen.getByText('Ticket /t/desk-skills/DS-676')).toBeTruthy();
    expect(document.querySelector('[data-page-title]').textContent).toBe('DS-676');
    act(() => links[0]('/inbox'));
    expect(screen.getByText('Inbox page')).toBeTruthy();
    act(() => links[0]('/t/desk-skills/DS-677'));
    act(() => links[0]('/usage'));
    expect(screen.getByText('Inbox page')).toBeTruthy();
  });
});

describe('the title bar, sidebar and status bar', () => {
  it('AC1 the needs-you pill and the Inbox badge follow the count, live, with no reload', async () => {
    const s = await open();
    const pill = screen.getByRole('button', { name: /^25 need you · oldest 12d 14h$/ });
    expect(pill.textContent).toBe('◆25');
    expect(document.querySelector('[data-badge="inbox"]').textContent).toBe('25');
    const reads = s.get.mock.calls.length;
    s.send('home', { ...fixture(), needs_you: { count: 24, put_off: 0, oldest_at: null } });
    expect(document.querySelector('[data-count="needs"]').textContent).toBe('24');
    expect(document.querySelector('[data-badge="inbox"]').textContent).toBe('24');
    expect(s.get.mock.calls.length).toBe(reads);
  });

  it('DS-1727 AC8 once the Inbox list is held, the pill and the Inbox badge count it, marked ◌ while the snapshot\'s count has moved from it', async () => {
    const s = await open();
    s.send('inbox', { at: AT, count: 27, needs_you: 25 });
    expect(document.querySelector('[data-count="needs"]').textContent).toBe('27');
    expect(document.querySelector('[data-badge="inbox"]').textContent).toBe('27');
    expect(document.querySelector('[data-not-current]')).toBeNull();
    s.send('home', { ...fixture(), needs_you: { count: 26, put_off: 0, oldest_at: null } });
    expect(document.querySelector('[data-count="needs"]').textContent).toBe('27');
    expect(document.querySelector('[data-not-current]').textContent).toBe('◌');
    expect(screen.getByRole('button', { name: '27 need you · being read again' })).toBeTruthy();
    // A new snapshot on the stream keeps the held list's figures.
    s.send('snapshot', { ...fixture(), needs_you: { count: 26, put_off: 0, oldest_at: null } });
    expect(document.querySelector('[data-count="needs"]').textContent).toBe('27');
    s.send('inbox', { at: AT, count: 26, needs_you: 26 });
    expect(document.querySelector('[data-count="needs"]').textContent).toBe('26');
    expect(document.querySelector('[data-not-current]')).toBeNull();
  });

  it("AC2 the Repos section lists each repo with its running and needs-you counts, a named batch under its repo", async () => {
    const s = await open();
    const rows = [...document.querySelectorAll('[data-repos] li')].map((li) => li.textContent);
    expect(rows).toEqual(['desk-skills● 4', 'DS-631', 'studia-web◆ 14', 'studia-zendesk◆ 5', 'ai-agents◆ 6● 3']);
    const batch = within(document.querySelector('[data-repos]')).getByText('DS-631').closest('li');
    expect(batch.dataset.under).toBe('bigbenjoman__desk-skills');
    expect(batch.previousElementSibling.textContent).toBe('desk-skills● 4');
    // A repo's row changes on its own event.
    s.send('repo', { slug: 'owner__studia-web', summary: repo('studia-web', { needs_you: 13 }) });
    expect(within(document.querySelector('[data-repos]')).getByText('◆ 13')).toBeTruthy();
  });

  it("a tickets event lands on the snapshot's rows for its repo: upserts replace or join, removed keys leave", async () => {
    const snapshot = fixture();
    snapshot.tickets = { owner__x: [{ key: 'X-1', state: 'ready' }, { key: 'X-2', state: 'ready' }] };
    const Rows = ({ snapshot: s }) => <p data-rows="">{(s?.tickets?.owner__x ?? []).map((t) => `${t.key}:${t.state}`).join(' ')}</p>;
    const s = await open({ routes: { ...SOME, inbox: Rows }, snapshot });
    cmd('1');
    const rows = () => document.querySelector('[data-rows]').textContent;
    s.send('tickets', { slug: 'owner__x', upsert: [{ key: 'X-2', state: 'running' }, { key: 'X-3', state: 'ready' }], remove: ['X-1'] });
    expect(rows()).toBe('X-2:running X-3:ready');
  });

  it('AC2 a repo set up with no batch yet is listed too, with no counts', async () => {
    const snapshot = fixture();
    snapshot.repos = [];
    snapshot.no_batch = ['forewatt'];
    await open({ snapshot });
    expect([...document.querySelectorAll('[data-repos] li')].map((li) => li.textContent)).toEqual(['forewatt']);
  });

  it('AC3 a repo name over 20 characters is cut short, its full name in the tooltip', async () => {
    const snapshot = fixture();
    snapshot.repos = [repo('sophos-education-studia-web-app', { slug: 'sophos-education__sophos-education-studia-web-app' })];
    await open({ snapshot });
    const row = document.querySelector('[data-repos] li');
    expect(row.textContent).toBe('sophos-education-st…');
    expect(row.title).toBe('sophos-education/sophos-education-studia-web-app');
  });

  describe('DS-1841 a batch row under its repo drops the repeated repo name', () => {
    const batchRows = async (repoName, names) => {
      const snapshot = fixture();
      snapshot.repos = [repo(repoName, { batches: names.map((name, i) => ({ id: `owner__${repoName}:${i}`, name, running: 0, needs_you: 0 })) })];
      await open({ snapshot });
      return [...document.querySelectorAll('[data-repos] li[data-under]')];
    };

    it('AC1 AC2 reads the ticket key alone, the full batch name in its tooltip', async () => {
      const [row] = await batchRows('studia-zendesk', ['studia-zendesk:SV-3456']);
      expect(row.textContent).toBe('SV-3456');
      expect(row.title).toBe('studia-zendesk:SV-3456');
    });

    it("AC3 a name that does not start with the repo's prefix is drawn unchanged", async () => {
      const rows = await batchRows('studia-web', ['nightly', 'studia-website:SV-1']);
      expect(rows.map((li) => li.textContent)).toEqual(['nightly', 'studia-website:SV-1']);
    });

    it('AC4 a name still over the limit after the prefix is cut with an ellipsis', async () => {
      const [row] = await batchRows('studia-web', ['studia-web:nightly-release-candidate-2']);
      expect(row.textContent).toBe('nightly-release-can…');
      expect(row.title).toBe('studia-web:nightly-release-candidate-2');
    });
  });

  it('AC4 the status bar reads the machine line and ends with the server', async () => {
    await open();
    const bar = document.querySelector('[data-status-bar]');
    expect(bar.querySelector('[data-segment="machine"]').textContent).toBe('● 7 workers · cap 30 · room for 7 more · 27.5 GiB free');
    expect(bar.lastElementChild.textContent).toBe('Server 127.0.0.1:4823 ●');
  });

  it('DS-1850 AC3 with workers paused at a usage limit, the status bar counts them apart from the running ones', async () => {
    await open({ snapshot: { ...fixture(), machine: { running: 27, paused: 12, cap: 30, room: 3, avail_gib: 22.2 } } });
    expect(document.querySelector('[data-status-bar] [data-segment="machine"]').textContent).toBe('● 15 running · 12 paused · cap 30 · room for 3 more · 22.2 GiB free');
  });

  it('AC5 narrowed to 1024 wide, the sidebar is the icon rail with numeric badges and the status bar goes', async () => {
    await open();
    expect(document.querySelector('[data-rail]')).toBeNull();
    act(() => { window.innerWidth = 1024; window.dispatchEvent(new Event('resize')); });
    const rail = document.querySelector('[data-rail]');
    expect(within(rail).getByRole('button', { name: 'Inbox' }).querySelector('[data-badge="inbox"]').textContent).toBe('25');
    expect(within(rail).getByRole('button', { name: 'Workers' }).querySelector('[data-badge="workers"]').textContent).toBe('7');
    expect(document.querySelector('[data-status-bar]')).toBeNull();
  });

  it('AC5 a rail badge over 99 reads 99+', async () => {
    const snapshot = fixture();
    snapshot.needs_you.count = 140;
    await open({ snapshot, width: 1024 });
    expect(document.querySelector('[data-rail] [data-badge="inbox"]').textContent).toBe('99+');
  });

  it('AC11 ⌘\\ hides the sidebar, and again shows it', async () => {
    await open();
    cmd('\\');
    expect(screen.queryByRole('navigation', { name: 'Desk' })).toBeNull();
    cmd('\\');
    expect(nav()).toBeTruthy();
  });

  it('AC12 every sidebar item takes focus, and the focus colour is 3:1 or more on the sidebar in light and dark', async () => {
    await open();
    const item = within(nav()).getByRole('button', { name: /Inbox/ });
    item.focus();
    expect(document.activeElement).toBe(item);
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'theme.css'), 'utf8');
    const vars = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
    const light = vars(css.match(/:root\{([\s\S]*?)\n\}/)[1]);
    const dark = vars(css.match(/:root\[data-theme="dark"\]\{([\s\S]*?)\n\}/)[1]);
    const lum = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    for (const t of [light, dark]) for (const surface of ['sidebar', 'sidebar-accent']) expect(contrast(t.focus, t[surface])).toBeGreaterThanOrEqual(3);
  });
});

describe('the banner slot', () => {
  const broken = (repos) => { const s = fixture(); s.repos = repos; return s; };

  it('AC7 a production-broken park is the first banner, with no dismiss control', async () => {
    await open({ snapshot: broken([repo('studia-web', { needs_you: 1, production_broken: ['SV-4021'] })]) });
    const [first] = banners();
    expect(first.textContent.replace(/Answer now$/, '')).toBe('!Production is broken in studia-web: SV-4021 is waiting for your answer.');
    expect(first.firstElementChild.textContent).toBe('!');
    expect(within(first).queryByRole('button', { name: /dismiss|close/i })).toBeNull();
    expect(within(first).getByRole('button', { name: 'Answer now' })).toBeTruthy();
  });

  it("DS-1007 AC1 Answer now opens SV-4021's Inbox item", async () => {
    const inbox = ({ path }) => <p>Inbox at {path}</p>;
    await open({ routes: { inbox }, snapshot: broken([repo('studia-web', { needs_you: 1, production_broken: ['SV-4021'] })]) });
    fireEvent.click(within(banners()[0]).getByRole('button', { name: 'Answer now' }));
    expect(screen.getByText('Inbox at /inbox/owner__studia-web/SV-4021/parked')).toBeTruthy();
  });

  it('AC7 with no Inbox yet, the banner offers no Answer now', async () => {
    await open({ routes: {}, snapshot: broken([repo('studia-web', { production_broken: ['SV-4021'] })]) });
    expect(within(banners()[0]).queryByRole('button')).toBeNull();
  });

  it('AC8 three at once: the two highest show, and "+1 more" lists the third', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await open({ snapshot: broken([repo('studia-web', { production_broken: ['SV-4021', 'SV-4022'] })]) });
    expect(banners().map((b) => b.dataset.banner)).toEqual(['broken owner__studia-web SV-4021', 'broken owner__studia-web SV-4022']);
    fireEvent.click(screen.getByRole('button', { name: '+1 more' }));
    expect(banners().map((b) => b.dataset.banner)).toEqual(['broken owner__studia-web SV-4021', 'broken owner__studia-web SV-4022', 'offline']);
  });

  it('AC9 offline: the offline banner shows and cannot be dismissed, and goes once back online', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await open();
    const [b] = banners();
    expect(b.textContent).toBe("You're offline. Queues and logs still update; PR and Jira panels show their last copy.");
    expect(within(b).queryByRole('button')).toBeNull();
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(banners()).toEqual([]);
  });

  it("AC10 ⌘-click on a ticket key opens its Jira page in the browser and the window stays where it was", async () => {
    const openExternal = vi.fn();
    window.desk = { openExternal };
    await open({ snapshot: broken([repo('studia-web', { production_broken: ['DS-563'], jira_browse: JIRA })]) });
    const before = document.body.innerHTML;
    const link = screen.getByRole('link', { name: /DS-563/ });
    expect(link.title).toBe('⌘-click to open DS-563 in Jira');
    fireEvent.click(link, { metaKey: true });
    expect(openExternal).toHaveBeenCalledWith('https://jira.example.net/browse/DS-563');
    fireEvent.click(link);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(document.body.innerHTML).toBe(before);
  });
});

describe('only the screens that exist', () => {
  it('AC13 a screen not shipped has no sidebar item, and its shortcut does nothing', async () => {
    await open({ routes: { inbox: page('Inbox') } });
    expect(within(nav()).queryByRole('button', { name: /Conversations/ })).toBeNull();
    expect(within(nav()).queryByRole('button', { name: /Workers/ })).toBeNull();
    cmd('1');
    expect(screen.getByText('Inbox page')).toBeTruthy();
    expect(document.querySelector('[data-page-title]').textContent).toBe('Inbox');
    // ⌘4 opens nothing, so the Inbox stays: had it gone to Conversations, the placeholder would show.
    cmd('4');
    expect(screen.getByText('Inbox page')).toBeTruthy();
    expect(document.querySelector('[data-page-title]').textContent).toBe('Inbox');
  });

  it('AC16 with Repos shipped, ⌘2 opens it from any screen, and the sidebar lists Repos ⌘2 with each repo under it', async () => {
    await open({ routes: { ...SOME, repos: ({ path }) => <p>Repos page {path}</p> } });
    cmd('1');
    cmd('2');
    expect(screen.getByText('Repos page /repos')).toBeTruthy();
    expect(document.querySelector('[data-page-title]').textContent).toBe('Repos');
    const label = within(nav()).getByRole('button', { name: 'Repos' });
    expect(label.title).toBe('Repos ⌘2');
    expect(label.textContent).toBe('Repos⌘2');
    expect(label.getAttribute('aria-keyshortcuts')).toBe('Meta+2');
    expect(label.getAttribute('aria-current')).toBe('page');
    expect(within(nav()).getByRole('list', { name: 'Repos' }).querySelectorAll('li').length).toBe(5);
    fireEvent.click(within(document.querySelector('[data-repos]')).getByRole('button', { name: /^studia-web/ }));
    expect(screen.getByText('Repos page /repos/owner__studia-web')).toBeTruthy();
    expect(document.querySelector('[data-page-title]').textContent).toBe('studia-web · Queue');
    fireEvent.click(label);
    expect(screen.getByText('Repos page /repos')).toBeTruthy();
  });

  it('DS-1007 AC4 ⌘1 opens the Inbox from a ticket page, and the sidebar lists Inbox ⌘1 with its count', async () => {
    await open({ routes: { inbox: page('Inbox'), ticket: page('Ticket') }, snapshot: { ...fixture(), repos: [repo('studia-web', { needs_you: 1, production_broken: ['SV-4021'] })] } });
    fireEvent.click(screen.getByRole('link', { name: /SV-4021/ }));
    expect(screen.getByText('Ticket page')).toBeTruthy();
    cmd('1');
    expect(screen.getByText('Inbox page')).toBeTruthy();
    expect(document.querySelector('[data-page-title]').textContent).toBe('Inbox');
    const item = within(nav()).getByRole('button', { name: /Inbox/ });
    expect(item.title).toBe('Inbox ⌘1');
    expect(item.getAttribute('aria-current')).toBe('page');
    expect(within(item).getByText('25').dataset.badge).toBe('inbox');
  });

  it('AC13 with no screen shipped, nothing opens one: no item, no pill link, the repos only listed', async () => {
    await open({ routes: {} });
    expect(within(nav()).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('button', { name: /need you/ })).toBeNull();
    expect(document.querySelectorAll('[data-repos] li').length).toBe(5);
  });
});

describe('Levers ⌘6 (DS-702)', () => {
  it('AC1 AC12 ⌘6 opens Levers, listed after Usage & costs and before Health and Decisions, its badge the levers waiting on you', async () => {
    const routes = { ...SOME, usage: page('Usage'), levers: page('Levers'), health: page('Health'), decisions: page('Decisions') };
    const s = await open({ routes, snapshot: { ...fixture(), levers: { state: 'needs_you', figures: { needs_you: 1 } } } });
    cmd('6');
    expect(screen.getByText('Levers page')).toBeTruthy();
    const names = within(nav()).getAllByRole('button').map((b) => b.getAttribute('title'));
    expect(names.filter((n) => /⌘[5-8]$/.test(n))).toEqual(['Usage & costs ⌘5', 'Levers ⌘6', 'Health ⌘7', 'Decisions ⌘8']);
    const item = within(nav()).getByRole('button', { name: /Levers/ });
    expect(item.querySelector('[data-badge="levers"]').textContent).toBe('◆ 1');
    s.send('home', { levers: { state: 'ok', figures: { needs_you: 0 } } });
    expect(document.querySelector('[data-badge="levers"]')).toBeNull();
  });
});

describe('Health ⌘7 and Decisions ⌘8 (DS-732)', () => {
  const routes = { ...SOME, health: page('Health'), decisions: page('Decisions') };
  const snap = () => ({ ...fixture(), health: { failing: 1, total: 9 }, decisions: { count: 12, since: new Date(2026, 10, 26, 8, 0).toISOString() } });

  it('both screens ship in the app\'s routes', async () => {
    const { ROUTES } = await import('./routes.js');
    expect([typeof ROUTES.health, typeof ROUTES.decisions]).toEqual(['function', 'function']);
  });

  it('AC8 ⌘7 opens Health from any screen, and the sidebar lists Health ⌘7 with its failing count', async () => {
    await open({ routes, snapshot: snap() });
    cmd('1');
    expect(screen.getByText('Inbox page')).toBeTruthy();
    cmd('7');
    expect(screen.getByText('Health page')).toBeTruthy();
    const item = within(nav()).getByRole('button', { name: /Health/ });
    expect(item.getAttribute('title')).toBe('Health ⌘7');
    expect(item.querySelector('[data-badge="health"]').textContent).toBe('✕ 1 failing');
  });

  it('AC9 ⌘8 opens Decisions from any screen, and the sidebar lists Decisions ⌘8 with its new count, live', async () => {
    const s = await open({ routes, snapshot: snap() });
    cmd('7');
    cmd('8');
    expect(screen.getByText('Decisions page')).toBeTruthy();
    const item = within(nav()).getByRole('button', { name: /Decisions/ });
    expect(item.getAttribute('title')).toBe('Decisions ⌘8');
    expect(item.querySelector('[data-badge="decisions"]').textContent).toBe('12 new');
    s.send('home', { decisions: { count: 13, since: snap().decisions.since }, health: { failing: 0, total: 9 } });
    expect(item.querySelector('[data-badge="decisions"]').textContent).toBe('13 new');
    expect(document.querySelector('[data-badge="health"]')).toBeNull();
  });
});

describe('the window is dragged by its top edge', () => {
  it('a system card, with no frame, keeps a 40 px drag strip', async () => {
    window.innerWidth = 1440;
    const s = stubServer();
    s.get.mockImplementation(async (url) => (url === '/api/setup' ? json({ installed: false }) : json({ error: { code: 'not_found' } }, 404)));
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: SOME }} />);
    await screen.findByText(/desk isn't installed/i);
    expect(screen.queryByRole('navigation', { name: 'Desk' })).toBeNull();
    expect(document.querySelector('[data-drag]')).toBeTruthy();
  });
});
