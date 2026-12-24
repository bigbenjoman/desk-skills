import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Prefs, usePrefs } from './color-scheme.js';
import { Settings, sectionOf } from './settings.jsx';
import { HistoryScreen } from './history.jsx';
import { client, readAgain } from './resources.js';
import { ROUTES } from './routes.js';
import { useKept } from './kept.js';

const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
// A window's fetch over a table of routes: anything else never answers.
const serve = (table) => vi.fn((url) => (url in table ? json(table[url]) : new Promise(() => {})));

const REPOS = [{ slug: 'studia__studia-web', name: 'studia-web' }, { slug: 'studia__studia-zendesk', name: 'studia-zendesk' }];
const WEB = { slug: 'studia__studia-web', name: 'studia-web', rows: [
  { group: 'Autonomy (§3)', id: 'pr-merge-green', label: 'Merge on green', value: 'ask', meaning: 'Desk asks you before each merge.', set: true },
  { group: 'People', id: 'jira-site', label: 'Jira site', value: 'Not set', meaning: "Desk can't use this until it's set.", set: false },
] };
const SUBS = { file: '~/.config/desk/subscriptions.md', pinned: ['studia-web and ai-agents run on ops@studia.example (work-2)'], rows: [
  { tool: 'Claude', email: 'ben@studia.example', name: 'default', plan: 'Max 20x', badge: 'Default', note: 'Claude default' },
  { tool: 'Claude', email: 'ops@studia.example', name: 'work-2', plan: null, badge: 'Pinned · 2 repos', note: null },
  { tool: 'Claude', email: 'ben@personal.example', name: 'work-3', plan: null, badge: 'Off', note: "desk won't pick it for new work." },
] };
const INSTALL = { checkout: '~/studia/desk-skills', checked_at: null, installed: { commit: 'c47f43ab00', at: null }, main: { commit: '3e91b0d200', ahead: 2, check: 'pending' },
  state: { glyph: '·', text: "· Waiting for main's tests check on 3e91b0d2. desk installs it once the check passes." }, updates: null };
const META = { version: 'c47f43ab00', app: { build: 'h1', failed: null }, installed: 'c47f43ab00', updates: { count: 3, names: ['context-audit', 'claude-statusline', 'plugin vercel'], at: '2026-11-27T08:00:00Z' } };
const TABLE = { '/api/settings/repos': REPOS, '/api/settings/repos/studia__studia-web': WEB, '/api/settings/subscriptions': SUBS, '/api/settings/install': INSTALL, '/api/meta': META,
  '/api/settings/repos/studia__studia-zendesk': { slug: 'studia__studia-zendesk', name: 'studia-zendesk', error: "Can't read studia-zendesk's desk setup (desk-config.md missing). Run /desk-setup to create it." } };

function appearance(dark) {
  window.matchMedia = vi.fn(() => ({ matches: dark, addEventListener: () => {}, removeEventListener: () => {} }));
}
function Harness({ path, get, bridge = null, go = () => {}, snapshot = null }) {
  const prefs = usePrefs(bridge);
  return <Prefs.Provider value={prefs}><Settings path={path} go={go} get={get} routes={ROUTES} snapshot={snapshot} /></Prefs.Provider>;
}

beforeEach(() => { appearance(false); });
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); delete document.documentElement.dataset.theme; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the repo list while it is read', () => {
  const SNAP = { repos: [{ name: 'studia-web' }, { name: 'studia-zendesk' }], no_batch: ['studia-zendesk', 'ai-agents'] };
  const held = () => document.querySelectorAll('[data-repo-held]');
  // A fetch over TABLE whose repo list waits until `answer` is called.
  const holdList = () => {
    const { '/api/settings/repos': list, ...rest } = TABLE;
    const others = serve(rest);
    let answer;
    const read = new Promise((ok) => { answer = () => ok(new Response(JSON.stringify(list))); });
    return { get: vi.fn((url) => (url === '/api/settings/repos' ? read : others(url))), answer };
  };

  it('holds a row in the repo list for each repo the snapshot names, until the list is read', async () => {
    const { get, answer } = holdList();
    render(<Harness path="/settings/install" get={get} snapshot={SNAP} />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(held()).toHaveLength(3);
    // The list can name a repo the snapshot does not, so what sits under it waits for the list itself.
    expect(within(nav).queryByRole('button', { name: /Desk install/ })).toBeNull();
    expect([...held()].every((li) => li.parentElement === within(nav).getByRole('list', { name: 'Repos' }))).toBe(true);
    await act(async () => { answer(); });
    await within(nav).findByRole('button', { name: 'studia-web' });
    expect(held()).toHaveLength(0);
    expect(within(nav).getByRole('button', { name: /Desk install/ })).toBeTruthy();
  });

  it('DS-1851 AC2: what sits under the repos is drawn afresh, never moved, when a failed read is tried again and finds some', async () => {
    let ok = false;
    const { '/api/settings/repos': list, ...rest } = TABLE;
    const get = vi.fn((url) => (url !== '/api/settings/repos' ? serve(rest)(url) : ok ? json(list) : json({ error: { message: 'no' } }, 500)));
    render(<Harness path="/settings/notifications" get={get} snapshot={SNAP} />);
    const install = await screen.findByRole('button', { name: /Desk install/ });
    const sender = screen.getByRole('region', { name: 'Who sends notifications' });
    ok = true;
    await act(async () => { await readAgain('/api/settings/repos'); });
    await screen.findByRole('switch', { name: 'Mute studia-web' });
    expect([install.isConnected, sender.isConnected]).toEqual([false, false]);
    expect(screen.getByRole('button', { name: /Desk install/ })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Who sends notifications' })).toBeTruthy();
  });

  it('Mute a repo holds a row for each of them too, and never says no repo is set up before the list is read', async () => {
    const { get, answer } = holdList();
    render(<Harness path="/settings/notifications" get={get} snapshot={SNAP} />);
    const mute = within(screen.getByRole('region', { name: 'Mute a repo' }));
    expect(document.querySelectorAll('[data-mute-held]')).toHaveLength(3);
    expect(mute.queryByText(/No repo is set up/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Who sends notifications' })).toBeNull();
    await act(async () => { answer(); });
    await mute.findByRole('switch', { name: 'Mute studia-web' });
    expect(document.querySelectorAll('[data-mute-held]')).toHaveLength(0);
  });

  it('holds none where no snapshot names a repo', () => {
    render(<Harness path="/settings" get={serve({})} />);
    expect(held()).toHaveLength(0);
  });

  it('with no snapshot and no list, what sits under the repos waits, and nothing says no repo is set up', async () => {
    const { get, answer } = holdList();
    render(<Harness path="/settings/notifications" get={get} />);
    expect(screen.queryByRole('button', { name: /Desk install/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Mute a repo' })).toBeNull();
    expect(screen.queryByText(/No repo is set up/)).toBeNull();
    await act(async () => { answer(); });
    expect(await screen.findByRole('switch', { name: 'Mute studia-web' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Desk install/ })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Who sends notifications' })).toBeTruthy();
  });

  it('holds none once the read has failed', async () => {
    render(<Harness path="/settings" get={vi.fn((url) => (url === '/api/settings/repos' ? json({ error: { message: 'no' } }, 500) : new Promise(() => {})))} snapshot={SNAP} />);
    await waitFor(() => expect(held()).toHaveLength(0));
  });
});

describe('a repo\'s settings', () => {
  it('AC1 shows each row\'s value and meaning, and an unset Jira site as Not set', async () => {
    render(<Harness path="/settings/repos/studia__studia-web" get={serve(TABLE)} />);
    const merge = await screen.findByText('Merge on green');
    const row = merge.closest('[data-row]');
    expect(within(row).getByText('ask')).toBeTruthy();
    expect(within(row).getByText('Desk asks you before each merge.')).toBeTruthy();
    const jira = screen.getByText('Jira site').closest('[data-row]');
    expect(within(jira).getByText('Not set')).toBeTruthy();
    expect(within(jira).getByText("Desk can't use this until it's set.")).toBeTruthy();
  });

  it('AC2 is read only, and says where changes are made', async () => {
    render(<Harness path="/settings/repos/studia__studia-web" get={serve(TABLE)} />);
    expect(await screen.findByText("These come from studia-web's desk setup. To change them, run /desk-setup: it checks each change with you before saving.")).toBeTruthy();
    const main = screen.getByText('Merge on green').closest('[data-row]').parentElement;
    expect(main.querySelectorAll('input, select, textarea').length).toBe(0);
  });

  it('AC3 says when the desk setup is missing', async () => {
    render(<Harness path="/settings/repos/studia__studia-zendesk" get={serve(TABLE)} />);
    expect(await screen.findByText("Can't read studia-zendesk's desk setup (desk-config.md missing). Run /desk-setup to create it.")).toBeTruthy();
  });
});

describe('subscriptions', () => {
  it('AC4 leads each row with its email, badges it, and points at Usage & costs', async () => {
    render(<Harness path="/settings/subscriptions" get={serve(TABLE)} />);
    await screen.findByText('ops@studia.example');
    const rows = [...document.querySelectorAll('[data-subscription]')];
    expect(rows.map((r) => [r.dataset.subscription, r.querySelector('[data-badge]').textContent]))
      .toEqual([['ben@studia.example', 'Default'], ['ops@studia.example', 'Pinned · 2 repos'], ['ben@personal.example', 'Off']]);
    expect(rows.map((r) => r.firstElementChild.firstElementChild.textContent)).toEqual(['ben@studia.example', 'ops@studia.example', 'ben@personal.example']);
    expect(screen.getByText("Make a default, pin a repo or add a subscription in Usage & costs, next to each subscription's limits.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Subscriptions' })).toBeTruthy();
  });
});

describe('Desk install', () => {
  it('DS-1879 AC2: gets focus back when its update count appeared or moved while away', async () => {
    const entry = { values: {} };
    const at = async (count) => {
      client.clear();
      const get = serve({ ...TABLE, '/api/meta': { ...META, updates: { ...META.updates, count } } });
      render(<div><HistoryScreen entry={entry}><Harness path="/settings/app" get={get} /></HistoryScreen></div>);
      return screen.findByRole('button', { name: `Desk install${count ? ` ${count} updates` : ''}` });
    };
    (await at(0)).focus();
    for (const count of [3, 4]) {
      cleanup();
      const install = await at(count);
      await waitFor(() => expect(document.activeElement).toBe(install));
    }
  });

  it('AC5 gives the state line while main waits for its tests check', async () => {
    render(<Harness path="/settings/install" get={serve(TABLE)} />);
    expect(await screen.findByText("· Waiting for main's tests check on 3e91b0d2. desk installs it once the check passes.")).toBeTruthy();
  });

  it('AC6 badges Desk install with the update count, and nothing else', async () => {
    render(<Harness path="/settings/app" get={serve(TABLE)} />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect((await within(nav).findByText('3 updates')).closest('button').textContent).toBe('Desk install3 updates');
    expect(document.querySelectorAll('[data-banner]').length).toBe(0);
  });
});

describe('App preferences: Open at login and Show dock badge (DS-734)', () => {
  it('AC11 AC12 default to Off and On, and save each through the app\'s own preferences', async () => {
    const bridge = { prefs: vi.fn(async () => ({})), setPref: vi.fn(async (k, v) => ({ [k]: v })) };
    render(<Harness path="/settings/app" get={serve(TABLE)} bridge={bridge} />);
    await act(async () => {});
    const login = screen.getByRole('radiogroup', { name: 'Open at login' });
    const badge = screen.getByRole('radiogroup', { name: 'Show dock badge' });
    expect(within(login).getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true');
    expect(within(badge).getByRole('radio', { name: 'On' }).getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(within(badge).getByRole('radio', { name: 'Off' })); });
    expect(bridge.setPref).toHaveBeenLastCalledWith('dockBadge', 'off');
    await act(async () => { fireEvent.click(within(login).getByRole('radio', { name: 'On' })); });
    expect(bridge.setPref).toHaveBeenLastCalledWith('openAtLogin', 'on');
  });
});

describe('App preferences', () => {
  it('DS-1883 states the worker restriction with no control for it, and links to the levers', async () => {
    const go = vi.fn();
    render(<Harness path="/settings" get={serve(TABLE)} go={go} />);
    await act(async () => {});
    const box = within(screen.getByRole('region', { name: 'Worker restrictions' }));
    expect(box.getByText('Fable is excluded across all worker routes. Nothing in this window can change that.')).toBeTruthy();
    expect(['button', 'switch', 'radio'].flatMap((r) => box.queryAllByRole(r))).toEqual([]);
    fireEvent.click(box.getByRole('link', { name: 'View controls' }));
    expect(go).toHaveBeenCalledWith('/levers/levers');
  });

  it('AC13 Theme Dark turns the window dark at once, and shows Saved for 2 s', async () => {
    let resolve;
    const bridge = { prefs: vi.fn(async () => ({ theme: 'system', density: 'comfortable' })), setPref: vi.fn(() => new Promise((r) => { resolve = r; })) };
    vi.useFakeTimers();
    render(<Harness path="/settings/app" get={serve(TABLE)} bridge={bridge} />);
    await act(async () => {});
    const dark = screen.getByRole('radio', { name: 'Dark' });
    await act(async () => { fireEvent.click(dark); });
    expect(dark.getAttribute('aria-checked')).toBe('true');
    expect(bridge.setPref).toHaveBeenCalledWith('theme', 'dark');
    expect(screen.queryByText('Saved')).toBeNull();
    await act(async () => { resolve({ theme: 'dark', density: 'comfortable' }); });
    expect(screen.getByText('Saved')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1999); });
    expect(screen.getByText('Saved')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('AC13 the theme lands on <html> as soon as it is picked', async () => {
    const bridge = { prefs: vi.fn(async () => ({})), setPref: vi.fn(async (k, v) => ({ theme: v, density: 'comfortable' })) };
    const get = serve({ ...TABLE, '/api/setup': { installed: true, repos: 1 }, '/api/snapshot': { at: new Date().toISOString(), rev: 1 } });
    vi.stubGlobal('caches', undefined);
    render(<App deps={{ get, Events: null, desk: bridge, routes: { settings: Settings } }} />);
    const button = await screen.findByRole('button', { name: /Settings/ });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('AC14 saves through the app\'s own preferences, and runs no desk command', async () => {
    const bridge = { prefs: vi.fn(async () => ({})), setPref: vi.fn(async (k, v) => ({ theme: v, density: 'comfortable' })) };
    const get = serve(TABLE);
    render(<Harness path="/settings/app" get={get} bridge={bridge} />);
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Dark' })); });
    expect(bridge.setPref).toHaveBeenCalledWith('theme', 'dark');
    expect(get.mock.calls.filter(([, o]) => o?.method && o.method !== 'GET')).toEqual([]);
  });

  it('AC15 a missing or unreadable preferences file is System and Comfortable, with no error', async () => {
    for (const prefs of [async () => null, async () => { throw new Error('unreadable'); }, async () => ({ theme: 'purple' })]) {
      render(<Harness path="/settings/app" get={serve(TABLE)} bridge={{ prefs, setPref: async () => null }} />);
      await act(async () => {});
      expect(screen.getByRole('radio', { name: 'System' }).getAttribute('aria-checked')).toBe('true');
      expect(screen.getByRole('radio', { name: 'Comfortable' }).getAttribute('aria-checked')).toBe('true');
      expect(screen.queryByRole('alert')).toBeNull();
      cleanup();
    }
  });
});

describe('Notifications (DS-736)', () => {
  // A bridge that saves what it is sent and answers with the file as saved.
  const saving = (stored = {}) => ({ prefs: vi.fn(async () => stored), setPref: vi.fn(async (k, v) => ({ ...stored, [k]: v })) });
  const open = async (bridge) => { render(<Harness path="/settings/notifications" get={serve(TABLE)} bridge={bridge} />); await act(async () => {}); };
  const row = (label) => screen.getByRole('switch', { name: label });

  it('AC6 unchecking A pass is refused saves it turned off, beside the defaults', async () => {
    const bridge = saving();
    await open(bridge);
    expect(row('A pass is refused').getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(row('A pass is refused')); });
    expect(bridge.setPref).toHaveBeenCalledWith('notifications', { off: ['needs', 'refused'], quiet: null, muted: [], sender: 'desk' });
    expect(row('A pass is refused').getAttribute('aria-checked')).toBe('false');
  });

  it('AC7 Production breaks stays checked when clicked, with its caption', async () => {
    const bridge = saving({ notifications: { off: ['production'] } });
    await open(bridge);
    const prod = row('Production breaks');
    expect(prod.getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(prod); });
    expect(prod.getAttribute('aria-checked')).toBe('true');
    expect(prod.getAttribute('aria-disabled')).toBe('true');
    expect(bridge.setPref).not.toHaveBeenCalled();
    expect(within(prod.closest('[data-kind]')).getByText("Always on: this is the one that can't wait.")).toBeTruthy();
  });

  it('AC8 AC9 quiet hours turn on at 19:00 to 08:00, and say production still notifies', async () => {
    const bridge = saving();
    await open(bridge);
    expect(screen.getByText('Production breaks still notify during quiet hours.')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Quiet from' })).toBeNull();
    await act(async () => { fireEvent.click(row('Quiet hours')); });
    expect(bridge.setPref).toHaveBeenLastCalledWith('notifications', expect.objectContaining({ quiet: { from: '19:00', to: '08:00' } }));
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Quiet from' }), { target: { value: '20:00' } }); });
    expect(bridge.setPref).toHaveBeenLastCalledWith('notifications', expect.objectContaining({ quiet: { from: '20:00', to: '08:00' } }));
  });

  it('AC10 muting a repo saves its slug, and says production still notifies', async () => {
    const bridge = saving();
    await open(bridge);
    const zendesk = await screen.findByRole('switch', { name: 'Mute studia-zendesk' });
    expect(zendesk.getAttribute('aria-checked')).toBe('false');
    await act(async () => { fireEvent.click(zendesk); });
    expect(bridge.setPref).toHaveBeenLastCalledWith('notifications', expect.objectContaining({ muted: ['studia__studia-zendesk'] }));
    expect(zendesk.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('A muted repo sends no notifications, except when production breaks.')).toBeTruthy();
  });

  it('AC5 Always the supervisor is picked from the Who sends cards; Desk is the recommended default', async () => {
    const bridge = saving();
    await open(bridge);
    expect(screen.getByRole('radio', { name: /Desk app when it's open/ }).getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Always the supervisor' })); });
    expect(bridge.setPref).toHaveBeenLastCalledWith('notifications', expect.objectContaining({ sender: 'supervisor' }));
    expect(screen.getByRole('radio', { name: 'Always the supervisor' }).getAttribute('aria-checked')).toBe('true');
  });

  it('AC11 a saved change shows Saved beside it for 2 s, and a refused save shows none', async () => {
    vi.useFakeTimers();
    const bridge = saving();
    await open(bridge);
    await act(async () => { fireEvent.click(row('A health check fails')); });
    const saved = within(row('A health check fails').closest('[data-kind]')).getByText('Saved');
    expect(saved).toBeTruthy();
    expect(screen.getAllByText('Saved')).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(1999); });
    expect(screen.queryByText('Saved')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Saved')).toBeNull();
    bridge.setPref.mockImplementation(async () => null);
    await act(async () => { fireEvent.click(row('A health check fails')); });
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('DS-1883 AC2 Tab reaches the locked row, which is announced as unavailable with its reason', async () => {
    await open(saving());
    const prod = row('Production breaks');
    expect([prod.tabIndex, prod.disabled]).toEqual([0, false]);
    prod.focus();
    expect(document.activeElement).toBe(prod);
    expect(prod.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(prod.getAttribute('aria-describedby')).textContent).toBe("Always on: this is the one that can't wait.");
    // A row that can be changed is not announced as unavailable.
    expect(row('A pass is refused').getAttribute('aria-disabled')).toBeNull();
  });

  it('DS-1883 AC3 a refused save says so, goes back to what the file holds, and still reads so when the screen returns', async () => {
    const bridge = saving({ notifications: { off: ['needs', 'health'] } });
    const get = serve(TABLE);
    // The preferences outlive the screen, as they do in the app.
    function Window({ path }) {
      const prefs = usePrefs(bridge);
      return <Prefs.Provider value={prefs}>{path && <Settings path={path} go={() => {}} get={get} routes={ROUTES} />}</Prefs.Provider>;
    }
    const { rerender } = render(<Window path="/settings/notifications" />);
    await act(async () => {});
    for (const refuse of [async () => false, async () => { throw new Error('disk full'); }]) {
      bridge.setPref.mockImplementation(refuse);
      await act(async () => { fireEvent.click(row('A health check fails')); });
      expect(row('A health check fails').getAttribute('aria-checked')).toBe('false');
      expect(screen.getByRole('alert').textContent).toBe('✕Not saved. Try again.');
      expect(screen.queryByText('Saved')).toBeNull();
    }
    rerender(<Window path={null} />);
    rerender(<Window path="/settings/notifications" />);
    expect(row('A health check fails').getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText('Saved')).toBeNull();
    // The next save that takes clears it.
    bridge.setPref.mockImplementation(async (k, v) => ({ [k]: v }));
    await act(async () => { fireEvent.click(row('A health check fails')); });
    expect(row('A health check fails').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the route', () => {
  it('AC16 ⌘, opens Settings from any screen, and the sidebar footer lists it', async () => {
    const get = serve({ ...TABLE, '/api/setup': { installed: true, repos: 1 }, '/api/snapshot': { at: new Date().toISOString(), rev: 1 }, '/api/inbox': { items: [] } });
    vi.stubGlobal('caches', undefined);
    render(<App deps={{ get, Events: null }} />);
    const footer = await screen.findByRole('button', { name: /^Settings/ });
    expect(footer.closest('nav').lastElementChild).toBe(footer.closest('ul'));
    act(() => { fireEvent.keyDown(window, { key: '1', metaKey: true }); });
    expect(document.querySelector('[data-page-title]').textContent).toBe('Inbox');
    act(() => { fireEvent.keyDown(window, { key: ',', metaKey: true }); });
    expect(await screen.findByRole('navigation', { name: 'Settings' })).toBeTruthy();
    expect(document.querySelector('[data-page-title]').textContent).toBe('Settings');
    act(() => { fireEvent.keyDown(window, { key: '1', metaKey: true }); });
    expect(document.querySelector('[data-page-title]').textContent).toBe('Inbox');
  });

  it('DS-736 AC2 a deep link from Desk.app (a clicked notification) opens its route', async () => {
    let link = null;
    const bridge = { prefs: vi.fn(async () => ({})), setPref: vi.fn(async () => null), onDeepLink: vi.fn((fn) => { link = fn; }) };
    const get = serve({ ...TABLE, '/api/setup': { installed: true, repos: 1 }, '/api/snapshot': { at: new Date().toISOString(), rev: 1 } });
    vi.stubGlobal('caches', undefined);
    render(<App deps={{ get, Events: null, desk: bridge, routes: { settings: Settings } }} />);
    await waitFor(() => expect(link).toBeTypeOf('function'));
    act(() => { link('/settings/notifications'); });
    expect(await screen.findByRole('switch', { name: 'Production breaks' })).toBeTruthy();
  });

  it('reads its section from the path', () => {
    expect(['/settings', '/settings/app', '/settings/notifications', '/settings/subscriptions', '/settings/install', '/settings/repos/a__b', '/settings/nope'].map((p) => sectionOf(p)))
      .toEqual([{ id: 'app' }, { id: 'app' }, { id: 'notifications' }, { id: 'subscriptions' }, { id: 'install' }, { id: 'repo', slug: 'a__b' }, { id: 'app' }]);
  });
});

// ---- the app's own banners and the release toast --------------------------------------------------

// An EventSource the test drives: `fire(name, data)` sends one event.
function stream() {
  const all = [];
  class Events {
    constructor() { this.l = {}; all.push(this); setTimeout(() => this.onopen?.(), 0); }
    addEventListener(n, f) { this.l[n] = f; }
    close() { this.closed = true; }
  }
  return { Events, fire: (n, d) => act(() => { all.at(-1).l[n]?.({ data: JSON.stringify(d) }); }), error: () => act(() => { all.at(-1).onerror?.(); }), all };
}
const AT = new Date(2026, 10, 27, 10, 12).toISOString();
function live(extra = {}) {
  let up = true;
  const table = { '/api/setup': { installed: true, repos: 1 }, '/api/snapshot': { at: AT, rev: 1 }, '/api/meta': META, '/api/inbox': { items: [] }, ...extra };
  const get = vi.fn((url) => (!up ? Promise.reject(new Error('down')) : url in table ? json(table[url]) : new Promise(() => {})));
  return { get, down: () => { up = false; }, up: () => { up = true; }, table };
}

describe('app updated', () => {
  it('AC7 a new app build while the window is open is the Reload banner', async () => {
    const s = stream();
    const w = live();
    vi.stubGlobal('caches', undefined);
    const reload = vi.fn();
    render(<App deps={{ get: w.get, Events: s.Events, reload }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    await act(async () => {});
    s.fire('server', { app: { build: 'h2', failed: null }, installed: META.installed });
    const banner = document.querySelector('[data-banner="app-updated"]');
    expect(banner.textContent).toContain('Desk updated. Reload to use the new version of the app.');
    expect(within(banner).getByRole('button', { name: 'Reload ⌘R' })).toBeTruthy();
    fireEvent.click(within(banner).getByRole('button', { name: 'Reload ⌘R' }));
    expect(reload).toHaveBeenCalledTimes(1);
    act(() => { fireEvent.keyDown(window, { key: 'r', metaKey: true }); });
    expect(reload).toHaveBeenCalledTimes(2);
    fireEvent.click(within(banner).getByRole('button', { name: 'Later' }));
    expect(document.querySelector('[data-banner="app-updated"]')).toBeNull();
  });

  it('AC7 the same build is no banner', async () => {
    const s = stream();
    vi.stubGlobal('caches', undefined);
    render(<App deps={{ get: live().get, Events: s.Events }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    await act(async () => {});
    s.fire('server', { app: { build: 'h1', failed: null }, installed: META.installed });
    expect(document.querySelector('[data-banner]')).toBeNull();
  });

  // "The filter text" is the answer typed and not sent, with the Inbox's filters and the item open: the
  // Inbox has no free-text filter. The keys are App's and the Inbox's own (App.jsx, inbox.jsx).
  it('AC8 a reload keeps the screen, the Inbox item open, its filters and the unsent answer', () => {
    function Probe() {
      const [path, setPath] = useKept('path', '/');
      const [sel, setSel] = useKept('inbox:sel', null);
      const [repo, setRepo] = useKept('inbox:repo', '');
      const [kind, setKind] = useKept('inbox:kind', '');
      const [draft, setDraft] = useKept('inbox:draft:SV-3844', '');
      const type = () => { setPath('/inbox'); setSel('SV-3844'); setRepo('studia-web'); setKind('park'); setDraft('run the checks'); };
      return <div data-kept={JSON.stringify([path, sel, repo, kind, draft])}><button type="button" onClick={type}>type</button></div>;
    }
    const keptNow = () => JSON.parse(document.querySelector('[data-kept]').dataset.kept);
    render(<Probe />);
    fireEvent.click(screen.getByRole('button', { name: 'type' }));
    window.dispatchEvent(new Event('pagehide')); // the reload
    cleanup();
    render(<Probe />);
    expect(keptNow()).toEqual(['/inbox', 'SV-3844', 'studia-web', 'park', 'run the checks']);
    cleanup();
    render(<Probe />); // read back once: a screen opened again later starts fresh
    expect(keptNow()).toEqual(['/', null, '', '', '']);
  });

  it('a kept value no screen takes after a reload is gone by the reload after', () => {
    function Draft({ id }) {
      const [draft, setDraft] = useKept(`inbox:draft:${id}`, '');
      return <div data-draft={draft}><button type="button" onClick={() => setDraft('use approach A')}>type</button></div>;
    }
    render(<Draft id="DS-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'type' }));
    window.dispatchEvent(new Event('pagehide')); // a reload, and DS-1 is no longer listed
    cleanup();
    render(<Draft id="DS-2" />);
    window.dispatchEvent(new Event('pagehide')); // a second reload
    cleanup();
    expect(sessionStorage.getItem('desk:kept:inbox:draft:DS-1')).toBeNull();
  });

  it('a 401 before Desk.app signs in again keeps an unsent answer, though the card unmounts its screen', async () => {
    function Draft() {
      const [draft, setDraft] = useKept('inbox:draft:SV-3844', '');
      return <div><span>{draft}</span><button type="button" onClick={() => setDraft('run the checks')}>type</button></div>;
    }
    const s = stream();
    let signedIn = true;
    const table = { '/api/setup': { installed: true, repos: 1 }, '/api/snapshot': { at: AT, rev: 1 }, '/api/meta': META };
    const get = vi.fn((url) => (url === '/api/setup' && !signedIn ? json({ error: { code: 'unauthorized' } }, 401) : url in table ? json(table[url]) : new Promise(() => {})));
    vi.stubGlobal('caches', undefined);
    render(<App deps={{ get, Events: s.Events, routes: { inbox: Draft } }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    await act(async () => {});
    act(() => { fireEvent.keyDown(window, { key: '1', metaKey: true }); });
    fireEvent.click(await screen.findByRole('button', { name: 'type' }));
    signedIn = false;
    await act(async () => { s.error(); });
    await vi.waitFor(() => { if (screen.queryByRole('button', { name: 'type' })) throw new Error('still mounted'); }, { timeout: 2000, interval: 5 });
    expect(sessionStorage.getItem('desk:kept:inbox:draft:SV-3844')).toBe('"run the checks"');
  });
});

describe('the server restarting after an update', () => {
  it('AC9 losing the server after it said so is the restarting banner over the last copy, AC10 then the reconnected toast', async () => {
    const s = stream();
    const w = live();
    vi.stubGlobal('caches', undefined);
    // A countdown second of 40 ms: the retry comes after 200 ms, and the toast then shows for 200 ms.
    render(<App deps={{ get: w.get, Events: s.Events, tickMs: 40 }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    await act(async () => {});
    s.fire('server', { app: META.app, installed: 'newer', restartRequired: true, restarting: true });
    w.down();
    await act(async () => { s.error(); });
    const banner = await vi.waitFor(() => { const b = document.querySelector('[data-banner="restarting"]'); if (!b) throw new Error('no banner yet'); return b; }, { timeout: 2000, interval: 5 });
    expect(banner.textContent).toContain("Desk's server is restarting after an update. Reconnecting… You're looking at the copy from 10:12.");
    expect(screen.queryByText("Desk can't reach its local server")).toBeNull();
    w.up();
    await vi.waitFor(() => { if (!screen.queryByText('Reconnected. Showing live data.')) throw new Error('no toast yet'); }, { timeout: 2000, interval: 10 });
    expect(document.querySelector('[data-banner="restarting"]')).toBeNull();
  });
});

describe('the app build failed', () => {
  it('AC11 says so when the window loads, with its sub-line and Open install log', async () => {
    const w = live({ '/api/meta': { ...META, app: { build: 'h1', failed: 'h2' } }, '/api/settings/install-log': { opened: '~/x' } });
    vi.stubGlobal('caches', undefined);
    render(<App deps={{ get: w.get, Events: null }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    const banner = await vi.waitFor(() => { const b = document.querySelector('[data-banner="app-failed"]'); if (!b) throw new Error('no banner'); return b; });
    expect(banner.textContent).toContain("Desk updated, but the app's new version didn't build. You're on the previous app version.");
    expect(banner.textContent).toContain('The update itself still applies: supervisors and workers run the new desk code. Only the window stays on the previous app.');
    fireEvent.click(within(banner).getByRole('button', { name: 'Open install log' }));
    expect(w.get).toHaveBeenCalledWith('/api/settings/install-log', { method: 'POST' });
    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss' }));
    expect(document.querySelector('[data-banner="app-failed"]')).toBeNull();
  });
});

describe('a desk release', () => {
  it('AC12 installed while the window is open is the release toast', async () => {
    const s = stream();
    vi.stubGlobal('caches', undefined);
    render(<App deps={{ get: live().get, Events: s.Events }} />);
    await screen.findByRole('navigation', { name: 'Desk' });
    await act(async () => {});
    s.fire('server', { app: META.app, installed: '3e91b0d2aa', released: { from: META.installed, commits: 2 } });
    expect(screen.getByText('Desk updated to 3e91b0d2 (2 commits). Supervisors move to it by themselves.').parentElement.textContent).toContain('✓');
  });
});

describe('Settings · Notifications as the supervisor reads it', () => {
  it('the window keeps exactly what the supervisor reads back', async () => {
    const { validNotify, NOTIFY_KINDS, DEFAULT_NOTIFY } = await import('./color-scheme.js');
    const { normalizeNotify, KINDS, DEFAULT_NOTIFY: SUPERVISOR_DEFAULT } = await import('../../bin/notify-sender.mjs');
    expect(NOTIFY_KINDS).toEqual(KINDS);
    expect(DEFAULT_NOTIFY).toEqual(SUPERVISOR_DEFAULT);
    const samples = [null, 'on', [1], {}, { off: ['digest', 'production', 'nope', 3, 'digest'] }, { off: 'digest' },
      { quiet: { from: '19:00', to: '08:00' } }, { quiet: { from: '08:00', to: '08:00' } }, { quiet: { from: '25:00', to: '08:00' } },
      { muted: ['a__b', '../etc', 'repo', 7, 'a__b'] }, { muted: Array.from({ length: 250 }, (_, i) => `o__r${i}`) },
      { sender: 'supervisor' }, { sender: 'x' }];
    for (const s of samples) expect(validNotify(s)).toEqual(normalizeNotify(s));
  });
});
