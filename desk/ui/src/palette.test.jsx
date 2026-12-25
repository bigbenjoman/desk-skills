import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { noMatch, PLACEHOLDER } from './palette.jsx';
import { stubServer as stubWith } from './test-server.js';

const AT = new Date(2026, 10, 26, 10, 8).toISOString();
const JIRA = 'https://jira.example.net/browse/';
const repo = (name, slug, more = {}) => ({ id: slug, slug, name, error: null, running: 0, needs_you: 0, waiting: 0,
  batches: [], production_broken: [], jira_browse: null, ...more });
const row = (key, group, pr = null, gh = 'bigbenjoman/desk-skills') => ({ key, group, state: group, pos: null, placed: true, lane: 'A', pr,
  pr_url: pr == null ? null : `https://github.com/${gh}/pull/${pr}`, stage: null });

// The local index: two repos' ticket rows as the snapshot carries them. DS-5630 and PR #31130 sit
// ahead of DS-563 and #3113, so an exact key has to rank first rather than come first by order.
const fixture = () => ({
  at: AT, rev: 1,
  needs_you: { count: 4, put_off: 0, oldest_at: AT },
  machine: { running: 2, cap: 30, room: 7, avail_gib: 27.5 },
  repos: [
    repo('desk-skills', 'bigbenjoman__desk-skills', { jira_browse: JIRA, needs_you: 2, waiting: 3 }),
    repo('studia-web', 'acme__studia-web', { needs_you: 2 }),
  ],
  no_batch: [],
  tickets: {
    'bigbenjoman__desk-skills': [row('DS-5630', 'running', 31130), row('DS-563', 'merging', 3113), row('DS-585', 'needs'), row('DS-600', 'needs')],
    'acme__studia-web': [row('SV-3844', 'needs'), row('SV-3952', 'needs', 3114, 'acme/studia-web'), row('SV-4000', 'ready')],
  },
});

// A desk-ui server with a stream the test drives: `send(event, data)` is the server emitting a change.
const stubServer = (snapshot = fixture()) => stubWith(snapshot);

const page = (name) => ({ path }) => <p data-page="">{name} page {path}</p>;
const ROUTES = { inbox: page('Inbox'), workers: page('Workers'), ticket: page('Ticket') };

async function open({ routes = ROUTES, snapshot } = {}) {
  window.innerWidth = 1440;
  const s = stubServer(snapshot);
  render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes }} />);
  await screen.findByText(/^As of /);
  return s;
}
const cmdK = () => act(() => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); });
const input = () => screen.getByRole('combobox', { name: PLACEHOLDER });
const type = (text) => act(() => { fireEvent.change(input(), { target: { value: text } }); });
const press = (key, more = {}) => act(() => { fireEvent.keyDown(input(), { key, ...more }); });
const options = () => screen.queryAllByRole('option');
const groups = () => screen.queryAllByRole('group').map((g) => g.firstChild.textContent);
const current = () => options().find((o) => o.getAttribute('aria-selected') === 'true');
const shown = () => document.querySelector('[data-page]')?.textContent;

beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
});
afterEach(() => { cleanup(); delete window.desk; });

describe('the command palette', () => {
  it('AC1 ⌘K then ds-563 puts DS-563 first, and Enter opens its ticket page', async () => {
    await open();
    cmdK();
    type('ds-563');
    expect(options()[0].textContent).toContain('DS-563');
    expect(options()[0].textContent).toContain('desk-skills');
    expect(current()).toBe(options()[0]);
    press('Enter');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(shown()).toBe('Ticket page /t/desk-skills/DS-563');
  });

  it('AC2 an unknown word says what a key looks like', async () => {
    await open();
    cmdK();
    type('foo');
    expect(options()).toHaveLength(0);
    expect(screen.getByRole('status').textContent).toBe('No ticket, PR or command matches "foo". Keys look like DS-563 or #3113.');
    expect(noMatch('foo')).toBe(screen.getByRole('status').textContent);
  });

  it('AC3 an empty query shows Recent, Needs you and Commands, with a Go to only for each routed screen', async () => {
    await open();
    cmdK();
    // No ticket opened yet: Recent still shows, saying so.
    expect(groups()).toEqual(['Recent', 'Needs you', 'Commands']);
    expect(within(screen.getAllByRole('group')[0]).queryAllByRole('option')).toHaveLength(0);
    expect(screen.getAllByRole('group')[0].textContent).toBe('RecentNo ticket pages opened yet.');
    type('sv-4000');
    press('Enter');
    cmdK();
    expect(groups()).toEqual(['Recent', 'Needs you', 'Commands']);
    const [recent, needs, commands] = screen.getAllByRole('group');
    expect(within(recent).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('SV-4000')]);
    expect(within(needs).getAllByRole('option')).toHaveLength(3);
    expect(within(needs).getAllByRole('option').map((o) => o.textContent.match(/[A-Z]+-\d+/)[0])).toEqual(['DS-585', 'DS-600', 'SV-3844']);
    expect(within(commands).getAllByRole('option').map((o) => o.textContent)).toEqual(['Go to Inbox⌘1', 'Go to Workers⌘3']);
  });

  it('DS-1861 a ticket whose step is someone else\'s says it waits on them, and is not listed under Needs you', async () => {
    const snapshot = fixture();
    Object.assign(snapshot.tickets['bigbenjoman__desk-skills'][2], { state: 'needs', group: 'fyi', owner: 'Chris Anthony' });
    await open({ snapshot });
    cmdK();
    expect(within(screen.getAllByRole('group')[1]).getAllByRole('option').map((o) => o.textContent.match(/[A-Z]+-\d+/)[0])).toEqual(['DS-600', 'SV-3844', 'SV-3952']);
    type('ds-585');
    expect(options()[0].textContent).toContain('waiting on Chris Anthony');
    expect(options()[0].textContent).not.toContain('needs you');
    type('ds-600');
    expect(options()[0].textContent).toContain('needs you');
  });

  it('AC4 #3113 puts PR #3113 first, Enter opens its PR tab and ⌘Enter opens it on GitHub', async () => {
    await open();
    window.desk = { openExternal: vi.fn() };
    cmdK();
    type('#3113');
    expect(groups()[0]).toBe('Pull requests');
    expect(options()[0].textContent).toMatch(/^#3113DS-563desk-skills/);
    press('Enter', { metaKey: true });
    expect(window.desk.openExternal).toHaveBeenCalledWith('https://github.com/bigbenjoman/desk-skills/pull/3113');
    cmdK();
    type('#3113');
    press('Enter');
    expect(shown()).toBe('Ticket page /t/desk-skills/DS-563/pr');
  });

  it('⌘Enter on a ticket opens it in Jira, where the repo has Jira', async () => {
    await open();
    window.desk = { openExternal: vi.fn() };
    cmdK();
    type('DS-563');
    press('Enter', { metaKey: true });
    expect(window.desk.openExternal).toHaveBeenCalledWith(`${JIRA}DS-563`);
  });

  it('> keeps to commands, arrows and Tab move between rows and groups, and Esc closes', async () => {
    await open();
    cmdK();
    type('>work');
    expect(options().map((o) => o.textContent)).toEqual(['Go to Workers⌘3']);
    type('');
    expect(current().textContent).toContain('DS-585');
    press('ArrowDown');
    expect(current().textContent).toContain('DS-600');
    press('Tab');
    expect(current().textContent).toBe('Go to Inbox⌘1');
    press('ArrowUp');
    expect(current().textContent).toContain('SV-3844');
    press('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the title bar search opens it, and ⌘K closes it again', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Search tickets, PRs, commands' }));
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
    expect(document.activeElement).toBe(input());
    cmdK();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('gives focus back to what had it when Esc closes it', async () => {
    await open();
    const search = screen.getByRole('button', { name: 'Search tickets, PRs, commands' });
    search.focus();
    fireEvent.click(search);
    expect(document.activeElement).toBe(input());
    press('Escape');
    expect(document.activeElement).toBe(search);
  });

  it('moves past a ticket listed in both Recent and Needs you', async () => {
    await open();
    cmdK();
    type('ds-585');
    press('Enter');
    cmdK();
    const [recent, needs] = screen.getAllByRole('group');
    expect(current()).toBe(within(recent).getByRole('option'));
    press('ArrowDown');
    expect(current()).toBe(within(needs).getAllByRole('option')[0]);
    press('ArrowDown');
    expect(current().textContent).toContain('DS-600');
  });

  it('keeps the row picked when the change stream moves the rows above it', async () => {
    const s = await open();
    cmdK();
    type('sv-');
    press('ArrowDown');
    expect(current().textContent).toContain('SV-3952');
    s.send('tickets', { slug: 'acme__studia-web', remove: ['SV-3844'] });
    expect(current().textContent).toContain('SV-3952');
    press('Enter');
    expect(shown()).toBe('Ticket page /t/studia-web/SV-3952');
  });

  it('lists no tickets or PRs until the ticket page is routed, and no repos until Repos is', async () => {
    await open({ routes: { inbox: page('Inbox') } });
    cmdK();
    type('ds');
    expect(screen.getByRole('status').textContent).toBe(noMatch('ds'));
    type('desk');
    expect(screen.getByRole('status')).toBeTruthy();
    cleanup();
    await open({ routes: { ...ROUTES, repos: page('Repos') } });
    cmdK();
    type('desk-skills');
    expect(options()[0].textContent).toBe('desk-skills◆ 2 · 3 waiting⏎');
    press('Enter');
    expect(shown()).toBe('Repos page /repos/bigbenjoman__desk-skills');
  });

  it('finds tickets the change stream adds, and drops those it removes', async () => {
    const s = await open();
    s.send('tickets', { slug: 'acme__studia-web', upsert: [row('SV-4100', 'needs')], remove: ['SV-4000'] });
    cmdK();
    type('sv-4');
    expect(options().map((o) => o.textContent.match(/[A-Z]+-\d+/)[0])).toEqual(['SV-4100']);
  });
});
