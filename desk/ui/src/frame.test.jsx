import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Frame } from './frame.jsx';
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

const THEME_CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'theme.css'), 'utf8');
// theme.css in the document until the test ends, so getComputedStyle answers from its rules.
const sheets = [];
const addSheet = (text) => {
  const el = document.createElement('style');
  el.textContent = text;
  document.head.append(el);
  sheets.push(el);
  return el.sheet;
};
// A colour as [r, g, b], from '#rrggbb' or the 'rgb(r, g, b)' getComputedStyle gives.
const rgb = (c) => (c.startsWith('#') ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c.match(/\d+/g).slice(0, 3).map(Number));
const lum = (colour) => {
  const [r, g, b] = rgb(colour).map((v) => v / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const INK = rgb('#220A0F');
const LEMON = rgb('#FFFDD3');

afterEach(() => { for (const el of sheets.splice(0)) el.remove(); });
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

  it("DS-1984 sends the Dock badge the Inbox's own count, as the sidebar shows it, where the two counts differ", async () => {
    const desk = bridge();
    const held = (count) => ({ ...fixture(), needs_you: { count: 111, put_off: 0, oldest_at: null }, inbox: { at: AT, count, needs_you: 111 } });
    const sidebar = () => document.querySelector('[data-badge="inbox"]').textContent;
    const s = stubServer(held(20));
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: SOME, desk }} />);
    await screen.findByText(/^As of /);
    await waitFor(() => expect(desk.badges).toEqual([20]));
    expect(sidebar()).toBe('20');
    // Only the Inbox's count moves: the badge hears it with the update that draws it.
    s.send('home', held(19));
    expect(sidebar()).toBe('19');
    expect(desk.badges).toEqual([20, 19]);
  });

  it('DS-1984 leaves the Dock badge as it was while neither count is known', async () => {
    const desk = bridge();
    const s = stubServer();
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: SOME, desk }} />);
    await screen.findByText(/^As of /);
    await waitFor(() => expect(desk.badges).toEqual([25]));
    s.send('home', { ...fixture(), needs_you: null });
    expect(screen.getByLabelText('Needs-you count pending')).toBeTruthy();
    expect(desk.badges).toEqual([25]);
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
  it.each([900, 1280, 1440].flatMap((width) => [false, true].map((dark) => [width, dark])))(
    'DS-1878 shows the approved Dispatch identity at %i px (dark: %s) without adding a tab stop', async (width, dark) => {
      window.matchMedia = vi.fn(() => ({ matches: dark, addEventListener() {}, removeEventListener() {} }));
      const snapshot = { ...fixture(), repos: [repo('example')], no_batch: [] };
      await open({ width, snapshot });
      expect(document.documentElement.dataset.theme).toBe(dark ? 'dark' : 'light');
      const brand = nav().querySelector('.desk-brand');
      addSheet(THEME_CSS);
      const { color, fontFamily, fontSize, fontWeight, letterSpacing } = getComputedStyle(brand);
      // The approved boards' lettering: the system font at 670, never the app's bundled Geist.
      expect(fontFamily.replace(/\s*,\s*/g, ',')).toBe('-apple-system,system-ui,sans-serif');
      expect([fontSize, fontWeight, letterSpacing].map(parseFloat)).toEqual([18, 670, -0.5]);
      expect(rgb(color)).toEqual(dark ? LEMON : INK);
      expect(contrast(color, getComputedStyle(document.documentElement).getPropertyValue('--sidebar').trim())).toBeGreaterThanOrEqual(4.5);
      const mark = brand.querySelector('img');
      expect(mark.getAttribute('src')).toMatch(/dispatch\.svg$/);
      expect([mark.width, mark.height, mark.alt]).toEqual([28, 28, '']);
      expect(brand.textContent).toBe(width < 1200 ? '' : 'Desk');
      expect(brand.getAttribute('aria-hidden')).toBe('true');
      expect(brand.querySelector('a, button, [tabindex]')).toBeNull();
      const items = within(nav()).getAllByRole('button');
      expect(items).toEqual([
        within(nav()).getByRole('button', { name: /Inbox/ }),
        within(nav()).getByRole('button', { name: /Workers/ }),
      ]);
      const search = screen.getByRole('button', { name: 'Search tickets, PRs, commands' });
      expect(search.compareDocumentPosition(items[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      items[0].focus();
      expect(document.activeElement).toBe(items[0]);
    }
  );

  it('DS-1878 on a dark Mac the wordmark is lemon before the theme is set, and ink once light is chosen', async () => {
    await open();
    const brand = nav().querySelector('.desk-brand');
    const sheet = addSheet(THEME_CSS);
    // jsdom never matches prefers-color-scheme, so the dark media rules are added as a dark Mac applies them.
    const darkRules = [...sheet.cssRules].filter((r) => r.media?.mediaText.includes('prefers-color-scheme: dark'));
    addSheet(darkRules.flatMap((r) => [...r.cssRules]).map((r) => r.cssText).join('\n'));
    delete document.documentElement.dataset.theme;
    expect(rgb(getComputedStyle(brand).color)).toEqual(LEMON);
    document.documentElement.dataset.theme = 'light';
    expect(rgb(getComputedStyle(brand).color)).toEqual(INK);
  });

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

  it('DS-1851 AC3 a count that changes is drawn afresh, never the same element with new digits, which would score as a layout shift', async () => {
    const s = await open();
    const counts = () => [document.querySelector('[data-count="needs"]'), document.querySelector('[data-badge="inbox"]')];
    const before = counts();
    s.send('home', { ...fixture(), needs_you: { count: 4, put_off: 0, oldest_at: null } });
    expect(counts().map((e) => e.textContent)).toEqual(['4', '4']);
    expect(before.map((e) => e.isConnected)).toEqual([false, false]);
  });

  it('DS-1851 AC3 the repos keep the order the window shows when a new snapshot ranks them another way, a new repo last', async () => {
    const s = await open();
    const rows = () => [...document.querySelectorAll('[data-repos] > li > div > :last-child > span:first-child')].map((e) => e.textContent);
    expect(rows()).toEqual(['desk-skills', 'studia-web', 'studia-zendesk', 'ai-agents']);
    const [desk, web, zendesk, agents] = fixture().repos;
    s.send('snapshot', { ...fixture(), repos: [repo('studia-new', { needs_you: 40 }), { ...agents, needs_you: 30 }, zendesk, web, desk] });
    expect(rows()).toEqual(['desk-skills', 'studia-web', 'studia-zendesk', 'ai-agents', 'studia-new']);
    // Its new count is drawn, in its old place.
    expect(within(nav()).getByText('ai-agents').parentElement.textContent).toBe('ai-agents◆ 30● 3');
  });

  it('DS-1851 AC3 a repo\'s batches keep their order too when a changed count ranks them another way, a new batch last', async () => {
    const s = await open();
    const under = () => [...document.querySelectorAll('[data-under="bigbenjoman__desk-skills"] button, [data-under="bigbenjoman__desk-skills"] > div')].map((e) => e.textContent);
    const batch = (key, needs_you = 0) => ({ id: `bigbenjoman__desk-skills:${key}`, name: `desk-skills:${key}`, running: 0, needs_you });
    const send = (batches) => s.send('snapshot', { ...fixture(), repos: fixture().repos.map((r) => (r.name === 'desk-skills' ? { ...r, batches } : r)) });
    send([batch('DS-631'), batch('DS-700', 2), batch('DS-701', 1)]);
    expect(under()).toEqual(['DS-631', 'DS-700◆ 2', 'DS-701◆ 1']);
    const rows = [...document.querySelectorAll('[data-under="bigbenjoman__desk-skills"]')];
    send([batch('DS-702', 9), batch('DS-701', 5), batch('DS-700', 2), batch('DS-631')]);
    expect(under()).toEqual(['DS-631', 'DS-700◆ 2', 'DS-701◆ 5', 'DS-702◆ 9']);
    expect([...document.querySelectorAll('[data-under="bigbenjoman__desk-skills"]')].slice(0, 3)).toEqual(rows);
  });

  it('DS-1851 AC3 in the rail too: a badge, the usage figure and the running count are each drawn afresh', () => {
    const usage = (pct) => ({ claude: [{ name: 'a', email: 'a@studia.example', label: 'a', is_default: true, off: false, pinned: [], reading: { at: Date.now(), five_hour: { pct, resets_at: Date.now() + 1e7 }, seven_day: null }, limit: null }], codex: [],
      default_email: 'a@studia.example', repos: [{ slug: 'x', name: 'x', source: 'default', known: true, email: 'a@studia.example', on: 'a', workers: 1, ready: 0 }], waiting: [] });
    const snap = (n, pct) => ({ ...fixture(), needs_you: { count: n, put_off: 0, oldest_at: null }, machine: { ...fixture().machine, running: n }, subscriptions: usage(pct) });
    const frame = (s) => <Frame snapshot={s} live path="/inbox" go={() => {}} routes={{ ...SOME, usage: () => null }} title="Inbox" />;
    window.innerWidth = 1024;
    const { rerender } = render(frame(snap(9, 8)));
    const counts = () => ['[data-rail] [data-badge="inbox"]', '[data-rail] [data-badge="usage"]', '[data-count="running"]'].map((q) => document.querySelector(q));
    const before = counts();
    expect(before.map((e) => e.textContent)).toEqual(['9', '8', '9']);
    rerender(frame(snap(12, 11)));
    expect(counts().map((e) => e.textContent)).toEqual(['12', '11', '12']);
    expect(before.map((e) => e.isConnected)).toEqual([false, false, false]);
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
    // Each row's own text: a repo's row is the first child of its item, its batches listed after it.
    const rows = [...document.querySelectorAll('[data-repos] li')].map((li) => (li.dataset.under ? li : li.firstElementChild).textContent);
    expect(rows).toEqual(['desk-skills● 4', 'DS-631', 'studia-web◆ 14', 'studia-zendesk◆ 5', 'ai-agents◆ 6● 3']);
    const batch = within(document.querySelector('[data-repos]')).getByText('DS-631').closest('li');
    expect(batch.dataset.under).toBe('bigbenjoman__desk-skills');
    expect(batch.parentElement.previousElementSibling.textContent).toBe('desk-skills● 4');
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

  describe('DS-1846 a repo with batches folds and opens with its chevron', () => {
    const FOLDED = 'desk.sidebar-folded';
    const batchesOf = (name, keys) => keys.map((k) => ({ id: `owner__${name}:${k}`, name: `${name}:${k}`, running: 0, needs_you: 0 }));
    const WEB = ['SV-4204', 'SV-4173', 'SV-4185', 'SV-5318', 'SV-5213', 'SV-5291', 'SV-4153', 'SV-4164', 'SV-4221', 'SV-4840', 'SV-5642', 'SV-4928'];
    // Four repos with batches, and one set up with none yet.
    const several = () => ({
      ...fixture(),
      repos: [
        repo('studia-web', { needs_you: 29, running: 6, batches: batchesOf('studia-web', WEB) }),
        repo('ai-agents', { needs_you: 29, batches: batchesOf('ai-agents', ['AA-222', 'AA-237']) }),
        repo('studia-zendesk', { needs_you: 8, batches: batchesOf('studia-zendesk', ['SV-3456']) }),
        repo('desk-skills', { needs_you: 4, running: 15, batches: batchesOf('desk-skills', ['DS-1762', 'DS-1795']) }),
      ],
      no_batch: ['new-repo'],
    });
    const REPOS = { ...SOME, repos: ({ path }) => <p>Repos page {path}</p> };
    const list = () => document.querySelector('[data-repos]');
    const chevron = (name) => within(list()).getByRole('button', { name: new RegExp(`^(Show|Hide) ${name} tickets$`) });
    const row = (name) => within(list()).getByRole('button', { name: new RegExp(`^${name}`) });
    const shown = (name) => [...list().querySelectorAll(`li[data-under="owner__${name}"]`)].filter((li) => !li.closest('[hidden]')).map((li) => li.textContent);
    const open4 = ['studia-web', 'ai-agents', 'studia-zendesk', 'desk-skills'];
    const expanded = () => open4.map((n) => chevron(n).getAttribute('aria-expanded'));
    const turned = (name) => chevron(name).querySelector('svg').classList.contains('rotate-90');
    // Opens the command palette's first row for `query`.
    const pick = (query) => {
      act(() => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); });
      const field = screen.getByRole('combobox', { name: 'Type a ticket, PR, repo or command' });
      fireEvent.change(field, { target: { value: query } });
      fireEvent.keyDown(field, { key: 'Enter' });
    };

    beforeEach(() => localStorage.removeItem(FOLDED));
    afterEach(() => localStorage.removeItem(FOLDED));

    it('AC1 AC2 the chevron hides the batch rows and points right, and again shows them and points down', async () => {
      await open({ routes: REPOS, snapshot: several() });
      expect(shown('studia-web').length).toBe(12);
      expect(turned('studia-web')).toBe(true);
      fireEvent.click(chevron('studia-web'));
      expect(shown('studia-web')).toEqual([]);
      expect(within(list()).queryByRole('button', { name: /^SV-4204/ })).toBeNull();
      expect(turned('studia-web')).toBe(false);
      expect(shown('ai-agents')).toEqual(['AA-222', 'AA-237']);
      fireEvent.click(chevron('studia-web'));
      expect(shown('studia-web')[0]).toBe('SV-4204');
      expect(shown('studia-web').length).toBe(12);
      expect(turned('studia-web')).toBe(true);
    });

    it("AC3 the repo's name opens its queue and leaves it open", async () => {
      await open({ routes: REPOS, snapshot: several() });
      fireEvent.click(row('studia-web'));
      expect(screen.getByText('Repos page /repos/owner__studia-web')).toBeTruthy();
      expect(chevron('studia-web').getAttribute('aria-expanded')).toBe('true');
      expect(shown('studia-web').length).toBe(12);
    });

    it('AC4 Option-click on a chevron folds every repo, and again opens every repo', async () => {
      await open({ routes: REPOS, snapshot: several() });
      fireEvent.click(chevron('ai-agents'), { altKey: true });
      expect(expanded()).toEqual(['false', 'false', 'false', 'false']);
      fireEvent.click(chevron('desk-skills'), { altKey: true });
      expect(expanded()).toEqual(['true', 'true', 'true', 'true']);
    });

    it('AC5 with the repo row focused, the left arrow folds it and the right arrow opens it', async () => {
      await open({ routes: REPOS, snapshot: several() });
      row('studia-web').focus();
      fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
      expect(shown('studia-web')).toEqual([]);
      fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
      expect(shown('studia-web')).toEqual([]);
      fireEvent.keyDown(document.activeElement, { key: 'ArrowRight' });
      expect(shown('studia-web').length).toBe(12);
      expect(document.activeElement).toBe(row('studia-web'));
    });

    it("AC6 the chevron is a button named for showing or hiding the repo's tickets, which says expanded or collapsed and names the list it controls", async () => {
      await open({ routes: REPOS, snapshot: several() });
      const c = chevron('studia-web');
      expect(c.tagName).toBe('BUTTON');
      expect(c.getAttribute('aria-label')).toBe('Hide studia-web tickets');
      expect(c.getAttribute('aria-expanded')).toBe('true');
      const controlled = document.getElementById(c.getAttribute('aria-controls'));
      expect(controlled.querySelectorAll('li[data-under="owner__studia-web"]').length).toBe(12);
      fireEvent.click(c);
      expect(c.getAttribute('aria-label')).toBe('Show studia-web tickets');
      expect(c.getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(c.getAttribute('aria-controls'))).toBe(controlled);
    });

    it('AC7 AC11 folded over its open batch, the repo row is the selected one, its counts as they were', async () => {
      await open({ routes: REPOS, snapshot: several() });
      fireEvent.click(within(list()).getByRole('button', { name: /^DS-1795/ }));
      expect(screen.getByText('Repos page /repos/owner__desk-skills:DS-1795')).toBeTruthy();
      const selected = (el) => el.getAttribute('aria-current') === 'page' && el.className.includes(' bg-primary');
      expect(selected(row('desk-skills'))).toBe(false);
      expect(row('desk-skills').textContent).toBe('desk-skills◆ 4● 15');
      fireEvent.click(chevron('desk-skills'));
      expect(shown('desk-skills')).toEqual([]);
      expect(selected(row('desk-skills'))).toBe(true);
      expect(row('desk-skills').textContent).toBe('desk-skills◆ 4● 15');
      // Another folded repo, with no open batch, is not selected.
      fireEvent.click(chevron('ai-agents'));
      expect(selected(row('ai-agents'))).toBe(false);
    });

    it('AC8 opening a batch of a folded repo opens the repo, the batch row selected', async () => {
      localStorage.setItem(FOLDED, JSON.stringify(['owner__desk-skills']));
      const links = [];
      window.desk = { onDeepLink: (fn) => links.push(fn) };
      await open({ routes: REPOS, snapshot: several() });
      cmd('1');
      expect(chevron('desk-skills').getAttribute('aria-expanded')).toBe('false');
      act(() => links[0]('/repos/owner__desk-skills:DS-1795'));
      expect(screen.getByText('Repos page /repos/owner__desk-skills:DS-1795')).toBeTruthy();
      expect(chevron('desk-skills').getAttribute('aria-expanded')).toBe('true');
      expect(shown('desk-skills')).toEqual(['DS-1762', 'DS-1795']);
      expect(within(list()).getByRole('button', { name: /^DS-1795/ }).getAttribute('aria-current')).toBe('page');
    });

    it('AC8 the command palette lists a batch, and opening it opens its folded repo', async () => {
      localStorage.setItem(FOLDED, JSON.stringify(['owner__desk-skills']));
      await open({ routes: REPOS, snapshot: several() });
      pick('ds-1795');
      expect(screen.getByText('Repos page /repos/owner__desk-skills:DS-1795')).toBeTruthy();
      expect(shown('desk-skills')).toEqual(['DS-1762', 'DS-1795']);
      expect(within(list()).getByRole('button', { name: /^DS-1795/ }).getAttribute('aria-current')).toBe('page');
    });

    it('AC8 the palette opens a repo folded over its open batch, from the batch itself and from its ticket page', async () => {
      const links = [];
      window.desk = { onDeepLink: (fn) => links.push(fn) };
      await open({ routes: { ...REPOS, ticket: ({ path }) => <p>Ticket page {path}</p> }, snapshot: several() });
      for (const from of ['/repos/owner__desk-skills:DS-1795', '/t/desk-skills/DS-1795']) {
        act(() => links[0](from));
        fireEvent.click(chevron('desk-skills'));
        expect(shown('desk-skills')).toEqual([]);
        pick('ds-1795');
        expect(screen.getByText('Repos page /repos/owner__desk-skills:DS-1795')).toBeTruthy();
        expect(shown('desk-skills')).toEqual(['DS-1762', 'DS-1795']);
      }
    });

    it("AC8 the page of the ticket a batch is named for, as the Inbox opens it, opens the folded repo with that batch selected, and a fold there holds across its tabs", async () => {
      localStorage.setItem(FOLDED, JSON.stringify(['owner__desk-skills']));
      const links = [];
      window.desk = { onDeepLink: (fn) => links.push(fn) };
      await open({ routes: { ...REPOS, ticket: ({ path, go }) => <button type="button" onClick={() => go(`${path}/pr`)}>Tab of {path}</button> }, snapshot: several() });
      act(() => links[0]('/t/desk-skills/DS-1795'));
      expect(shown('desk-skills')).toEqual(['DS-1762', 'DS-1795']);
      expect(within(list()).getByRole('button', { name: /^DS-1795/ }).getAttribute('aria-current')).toBe('page');
      fireEvent.click(chevron('desk-skills'));
      fireEvent.click(screen.getByRole('button', { name: 'Tab of /t/desk-skills/DS-1795' }));
      expect(screen.getByRole('button', { name: 'Tab of /t/desk-skills/DS-1795/pr' })).toBeTruthy();
      expect(shown('desk-skills')).toEqual([]);
    });

    it('AC8 a batch opened before the snapshot lists it opens its folded repo once it does, and a later fold holds', async () => {
      const links = [];
      window.desk = { onDeepLink: (fn) => links.push(fn) };
      const s = await open({ routes: REPOS, snapshot: several() });
      fireEvent.click(chevron('desk-skills'));
      act(() => links[0]('/repos/owner__desk-skills:DS-1900'));
      expect(shown('desk-skills')).toEqual([]);
      const next = several();
      next.repos[3].batches = batchesOf('desk-skills', ['DS-1762', 'DS-1795', 'DS-1900']);
      s.send('home', next);
      expect(shown('desk-skills')).toEqual(['DS-1762', 'DS-1795', 'DS-1900']);
      fireEvent.click(chevron('desk-skills'));
      s.send('home', { ...next, needs_you: { ...next.needs_you } });
      expect(shown('desk-skills')).toEqual([]);
    });

    it('AC9 the folded repos are still folded after a relaunch, every other repo open', async () => {
      await open({ routes: REPOS, snapshot: several() });
      fireEvent.click(chevron('studia-web'));
      fireEvent.click(chevron('ai-agents'));
      expect(JSON.parse(localStorage.getItem(FOLDED))).toEqual(['owner__studia-web', 'owner__ai-agents']);
      cleanup();
      await open({ routes: REPOS, snapshot: several() });
      expect(expanded()).toEqual(['false', 'false', 'true', 'true']);
      expect(shown('studia-web')).toEqual([]);
      expect(shown('desk-skills')).toEqual(['DS-1762', 'DS-1795']);
    });

    it('AC10 a repo with no batch yet has no chevron, its name in line with the others', async () => {
      await open({ routes: REPOS, snapshot: several() });
      const idle = within(list()).getByText('new-repo').closest('li');
      expect(within(idle).queryByRole('button')).toBeNull();
      const indent = (el) => el.className.split(' ').filter((c) => c.startsWith('pl-'));
      expect(indent(within(list()).getByText('new-repo').parentElement)).toEqual(indent(row('studia-web')));
    });

    it('AC12 a repo set up while others are folded starts open', async () => {
      const s = await open({ routes: REPOS, snapshot: several() });
      fireEvent.click(chevron('ai-agents'), { altKey: true });
      const next = several();
      next.repos.push(repo('forewatt', { batches: batchesOf('forewatt', ['FW-1']) }));
      s.send('home', next);
      expect(chevron('forewatt').getAttribute('aria-expanded')).toBe('true');
      expect(shown('forewatt')).toEqual(['FW-1']);
      expect(expanded()).toEqual(['false', 'false', 'false', 'false']);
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
    const css = THEME_CSS;
    const vars = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
    const light = vars(css.match(/:root\{([\s\S]*?)\n\}/)[1]);
    const dark = vars(css.match(/:root\[data-theme="dark"\]\{([\s\S]*?)\n\}/)[1]);
    for (const t of [light, dark]) for (const surface of ['sidebar', 'sidebar-accent']) expect(contrast(t.focus, t[surface])).toBeGreaterThanOrEqual(3);
    // The open row: its text, counts and focus outline are all primary-fg on primary.
    for (const t of [light, dark]) expect(contrast(t['primary-fg'], t.primary)).toBeGreaterThanOrEqual(4.5);
    for (const t of [light, dark]) for (const text of ['foreground', 'muted-fg', 'needs', 'fail', 'run']) {
      for (const surface of ['background', 'sidebar', 'sidebar-accent', 'muted']) expect([text, surface, contrast(t[text], t[surface]) >= 4.5]).toEqual([text, surface, true]);
    }
  });
});

describe('DS-1879 the refreshed sidebar and its rail', () => {
  const ALL = Object.fromEntries(['inbox', 'repos', 'workers', 'conversations', 'usage', 'levers', 'health', 'decisions', 'settings'].map((id) => [id, page(id)]));
  const LABELS = ['Inbox', 'Repos', 'Workers', 'Conversations', 'Usage & costs', 'Levers', 'Health', 'Decisions', 'Settings'];
  const resize = (width) => act(() => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); });
  const item = (id) => nav().querySelector(`button[data-nav="${id}"]`);

  it('AC1 collapsed to the rail, every destination is still a named button in the tab order, in the sidebar\'s order, and opens its screen', async () => {
    await open({ routes: ALL });
    resize(900);
    const buttons = within(nav()).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(LABELS);
    for (const b of buttons) {
      expect([b.disabled, b.tabIndex, !!b.querySelector('svg')]).toEqual([false, 0, true]);
      b.focus();
      expect(document.activeElement).toBe(b);
      fireEvent.click(b);
      expect(screen.getByText(`${b.dataset.nav} page`)).toBeTruthy();
      expect(b.getAttribute('aria-current')).toBe('page');
    }
  });

  it('AC1 the destination holding focus keeps it when the sidebar collapses, opens again, or is hidden and shown', async () => {
    await open({ routes: ALL });
    item('health').focus();
    resize(900);
    expect(document.querySelector('[data-rail]').contains(item('health'))).toBe(true);
    expect(document.activeElement).toBe(item('health'));
    resize(1440);
    expect(document.querySelector('[data-rail]')).toBeNull();
    expect(document.activeElement).toBe(item('health'));
    cmd('\\');
    expect(document.activeElement).toBe(document.body);
    cmd('\\');
    expect(document.activeElement).toBe(item('health'));
    // A repo's row, which the rail does not draw, hands its focus to Repos.
    within(document.querySelector('[data-repos]')).getByRole('button', { name: /^studia-web/ }).focus();
    resize(900);
    expect(document.activeElement).toBe(item('repos'));
  });

  it('AC1 a collapse leaves focus alone when it is on the page, not the sidebar', async () => {
    await open({ routes: { ...ALL, inbox: () => <button type="button">On the page</button> } });
    cmd('1');
    const on = screen.getByRole('button', { name: 'On the page' });
    on.focus();
    resize(900);
    expect(document.activeElement).toBe(on);
  });

  it('refuses a destination not loaded while the server is down, in the rail as in the sidebar', () => {
    const go = vi.fn();
    for (const width of [900, 1440]) {
      window.innerWidth = width;
      const { unmount } = render(<Frame snapshot={fixture()} live={false} path="/inbox" go={go} routes={ALL} title="Inbox" reach={(to) => to !== '/health'} />);
      expect([item('health').disabled, item('health').title]).toEqual([true, 'Opens once the server is back']);
      fireEvent.click(item('health'));
      expect(go).not.toHaveBeenCalled();
      expect(item('workers').disabled).toBe(false);
      unmount();
    }
  });

  it('the rail\'s failing count sits on the rail\'s own colour while Health is the open, yellow row', async () => {
    await open({ routes: ALL, snapshot: { ...fixture(), health: { failing: 3, total: 130 } } });
    resize(900);
    const badge = () => item('health').querySelector('[data-badge="health"]').classList;
    expect([badge().contains('bg-fail-bg'), badge().contains('bg-sidebar')]).toEqual([true, false]);
    fireEvent.click(item('health'));
    expect([badge().contains('bg-fail-bg'), badge().contains('bg-sidebar'), badge().contains('text-fail')]).toEqual([false, true, true]);
  });

  it('AC3 a long label is the part that gives way, and a repo\'s counts and the server\'s state are not', async () => {
    const long = 'a-repository-with-a-very-long-name';
    const snapshot = { ...fixture(), health: { failing: 120, total: 130 }, machine: { running: 127, paused: 112, cap: 130, room: 103, avail_gib: 122.2 },
      repos: [repo(long, { running: 127, needs_you: 114, batches: [{ id: `owner__${long}:b`, name: `${long}:nightly-release-candidate-2`, running: 12, needs_you: 114 }] })] };
    await open({ routes: { ...ALL, repos: page('repos') }, snapshot });
    act(() => { fireEvent.click(within(document.querySelector('[data-repos]')).getByRole('button', { name: /^a-repository/ })); });
    const cut = (el) => el.classList.contains('truncate') && el.classList.contains('min-w-0');
    expect([...nav().querySelectorAll('button[data-nav]')].map((b) => cut(b.querySelector('svg + span')))).toEqual(LABELS.map(() => true));
    for (const li of document.querySelectorAll('[data-repos] li')) {
      const [label, counts] = (li.dataset.under ? li.firstElementChild : li.querySelector(':scope > div > :last-child')).children;
      expect([cut(label), counts.classList.contains('shrink-0')]).toEqual([true, true]);
    }
    expect(cut(document.querySelector('[data-page-title]'))).toBe(true);
    expect(cut(document.querySelector('[data-segment="machine"]'))).toBe(true);
    expect(document.querySelector('[data-segment="server"]').classList.contains('shrink-0')).toBe(true);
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
    expect(label.textContent).toBe('Repos');
    expect(label.getAttribute('aria-keyshortcuts')).toBe('Meta+2');
    expect(label.getAttribute('aria-current')).toBe('page');
    expect(within(nav()).getByRole('list', { name: 'Repositories' }).querySelectorAll('li').length).toBe(5);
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
    // The one button left folds a repo's batches, and opens no screen.
    expect(within(nav()).queryAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Hide desk-skills tickets']);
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

describe('DS-1851 the sidebar on a first load, with no snapshot saved', () => {
  const frame = (snapshot, more = {}) => <Frame snapshot={snapshot} live path="/inbox" go={() => {}} routes={{ ...SOME, settings: () => null }} title="Inbox" {...more} />;
  const settings = () => within(nav()).queryByRole('button', { name: /Settings/ });
  const workers = () => within(nav()).queryByRole('button', { name: /Workers/ });
  beforeEach(() => { window.innerWidth = 1440; });
  afterEach(() => { vi.useRealTimers(); });

  it('draws every screen at once, the repos after them, so the snapshot moves none of them', () => {
    const { rerender } = render(frame(null));
    const early = [workers(), settings()];
    expect(early.every(Boolean)).toBe(true);
    expect(within(nav()).queryByText('No repos set up yet')).toBeNull();
    rerender(frame(fixture()));
    expect([workers(), settings()]).toEqual(early);
    const repos = document.querySelector('[data-repos]');
    expect(repos.querySelectorAll('li').length).toBe(5);
    expect(workers().compareDocumentPosition(repos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Settings is outside the part that scrolls, so a long list of repos never pushes it away.
    expect(repos.parentElement.classList.contains('overflow-y-auto')).toBe(true);
    expect(repos.parentElement.contains(settings())).toBe(false);
  });

  it('draws them while the server is down, whatever was read', () => {
    render(frame(null, { reach: () => false }));
    expect(workers()).toBeTruthy();
    expect(settings()).toBeTruthy();
  });

  it('says no repos are set up only once the server has answered, however slow the snapshot is', async () => {
    let answer;
    const s = stubServer();
    const served = s.get.getMockImplementation();
    s.get.mockImplementation((url, o) => (url === '/api/snapshot' ? new Promise((ok) => { answer = () => ok(json({ error: { code: 'read' } }, 500)); }) : served(url, o)));
    vi.useFakeTimers();
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: SOME }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(answer).toBeTruthy();
    const none = () => within(nav()).queryByText('No repos set up yet');
    const early = workers();
    expect(early).toBeTruthy();
    expect(none()).toBeNull();
    await act(async () => { answer(); await vi.advanceTimersByTimeAsync(10); });
    expect(none()).toBeTruthy();
    // The stream's first snapshot brings the repos, under the rows already drawn.
    s.send('snapshot', fixture());
    expect(none()).toBeNull();
    expect(workers()).toBe(early);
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
