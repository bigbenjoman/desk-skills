import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { blockedIn, restartAsked, Writes } from './connection.jsx';
import { Health } from './health.jsx';
import { startHistory } from './history.jsx';
import { DRAFT, useKept } from './kept.js';
import { client } from './resources.js';
import { RestartDesk } from './restart.jsx';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refusal = (code, message, status = 409) => json({ error: { code, message } }, status);
const AT = new Date(2026, 11, 26, 10, 7).toISOString();
const DESK = { id: 'desk', name: 'desk', state: 'ok', text: 'Desk c47f43ab', at: AT };
const COMMAND = 'launchctl kickstart -k gui/501/com.desk-skills.ui';
const OVER = { id: 'memory', name: 'memory', state: 'failed', why: 'desk-ui holds 712 MB, over its 600 MB budget', runs: 1, since: AT, holds: 'holds nothing', fix: 'Restart desk-ui.', run: COMMAND, repos: [] };

// Desk's server as Health reads it: `held` is GET /api/restart's body, `answers` what each POST gets in turn.
let held, answers, posted;
const get = vi.fn(async (url, options) => {
  if (url === '/api/health') return json({ at: AT, rows: held.over ? [OVER, DESK] : [DESK] });
  if (url !== '/api/restart') return json({}, 404);
  if (options?.method !== 'POST') return json(held);
  posted.push(JSON.parse(options.body));
  return answers.shift() ?? json({ restarting: true }, 202);
});
const line = (id) => document.querySelector(`[data-row="${id}"]`);
const button = (id = 'desk-memory') => within(line(id)).getByRole('button', { name: 'Restart Desk' });
const dialog = () => screen.findByRole('alertdialog');
const press = async (el) => { await act(async () => { fireEvent.click(el); }); };

beforeEach(() => {
  client.clear();
  sessionStorage.clear();
  held = { server_mb: 412, turns: 0, refused: null, failed: null };
  answers = [];
  posted = [];
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  window.desk = { memory: vi.fn(async () => 655), restart: vi.fn(() => new Promise(() => {})) };
});
afterEach(() => { cleanup(); delete window.desk; });

const inDesk = (page) => <RestartDesk get={get} desk={window.desk}>{page}</RestartDesk>;
async function open(more = null) {
  const drawn = render(inDesk(<>{more}<Health snapshot={{ at: AT }} get={get} /></>));
  await vi.waitFor(() => expect(line('desk-memory')?.textContent).toMatch(/ MB/));
  return drawn;
}

describe('Restart Desk', () => {
  it('AC1 under the budget, the button is shown with what the server and the app hold now, as two figures in MB', async () => {
    await open();
    expect(line('desk-memory').querySelector('[data-line]').textContent).toBe('Server 412 MB · app 655 MB');
    expect(button().disabled).toBe(false);
    expect(line('memory')).toBeNull();
  });

  it('a figure that cannot be read says so, rather than showing a number', async () => {
    window.desk.memory = async () => null;
    await open();
    expect(line('desk-memory').querySelector('[data-line]').textContent).toBe('Server 412 MB · app not measured');
  });

  it('AC2 with no turn running and nothing unsent, it asks the server, then the app, with no question', async () => {
    await open();
    await press(button());
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([{ lose_turns: false }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(restartAsked()).toBe(true);
    const busy = within(line('desk-memory')).getByRole('button', { name: 'Restarting…' });
    await press(busy);
    expect(posted).toHaveLength(1);
  });

  it('AC5 with a turn running, it says the turn will be lost and restarts only once confirmed', async () => {
    held.turns = 1;
    await open();
    await press(button());
    expect((await dialog()).textContent).toContain('A conversation has a turn running. That turn will be lost.');
    expect(document.activeElement.textContent).toBe('Keep working');
    await press(screen.getByRole('button', { name: 'Keep working' }));
    expect([screen.queryByRole('alertdialog'), posted, window.desk.restart.mock.calls]).toEqual([null, [], []]);
    await press(button());
    await press(within(await dialog()).getByRole('button', { name: 'Restart Desk' }));
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([{ lose_turns: true }]);
  });

  it('AC5 a turn that starts after the press is asked about too', async () => {
    await open();
    answers = [refusal('turn', 'A conversation has a turn running, which a restart would lose.')];
    await press(button());
    expect((await dialog()).textContent).toContain('That turn will be lost.');
    expect(window.desk.restart).not.toHaveBeenCalled();
  });

  // An Inbox answer typed in a visit Back returns to, as useHistory keeps it.
  function Visits({ text }) {
    const [history] = useKept('history', { ...startHistory('/inbox'), entries: [{ path: '/inbox', values: { [`${DRAFT}DS-1`]: text }, places: {} }, { path: '/health', values: {}, places: {} }] });
    return <i>{history.index}</i>;
  }
  it('AC6 with text typed and not sent, it says the text will be lost and restarts only once confirmed', async () => {
    await open(<Visits text="use the blue one" />);
    await press(button());
    expect((await dialog()).textContent).toContain('You have an Inbox answer typed but not sent. That text will be lost.');
    expect(posted).toEqual([]);
    await press(within(await dialog()).getByRole('button', { name: 'Restart Desk' }));
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalledTimes(1));
  });
  it('AC6 a draft that is only spaces asks nothing', async () => {
    await open(<Visits text="  " />);
    await press(button());
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalledTimes(1));
  });
  for (const back of [false, true]) it(`AC2 an answer sent asks nothing, though its screen was left ${back ? 'and gone back to ' : ''}before Desk had recorded it`, async () => {
    const parked = { id: 'web:DS-1:parked', cause: null, kind: 'parked', repo: 'web', batch: 'web', key: 'DS-1', ticket: 'DS-1', since: AT, waited_s: 60, question: 'Which one?', note: null,
      behind: 0, production_broken: false, repo_level: false, pr: null, approve: null, actions: [{ action: 'resume', recommended: true, why: null, note: null, needs_text: true }] };
    let recorded, link;
    const all = async (url, options) => {
      if (url === '/api/setup') return json({ installed: true, checkout: '~/desk', repos: 1, found: [] });
      if (url === '/api/snapshot') return json({ at: AT, needs_you: { count: 1 }, repos: [{ id: 'web', slug: 'web', name: 'web', error: null, needs_you: 1, production_broken: [] }] });
      if (url.startsWith('/api/inbox')) return json({ v: 1, generated_at: AT, settled: false, count: 1, put_off: 0, items: [parked], settled_at: null, github: null, next_pass_at: null, next_checkin_at: null });
      if (options?.method === 'POST' && url.endsWith('/record')) return new Promise((r) => { recorded = () => r(json({ exit: 0, stdout: 'recorded\n', stderr: '' })); });
      return get(url, options);
    };
    window.desk.onDeepLink = (fn) => { link = fn; };
    render(<App deps={{ get: all, Events: null, desk: window.desk }} />);
    await vi.waitFor(() => expect(link).toBeTruthy());
    await act(async () => { link(`/inbox/${encodeURIComponent(parked.id)}`); });
    fireEvent.click(await screen.findByRole('radio', { name: /resume/ }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'What should the worker do?' }), { target: { value: 'use the blue one' } });
    await press(screen.getByRole('button', { name: /^Send answer to DS-1/ }));
    await act(async () => { link('/health'); });
    await vi.waitFor(() => expect(line('desk-memory')).toBeTruthy());
    if (back) {
      await act(async () => { fireEvent.keyDown(window, { key: '[', metaKey: true }); });
      expect((await screen.findByRole('textbox', { name: 'What should the worker do?' })).value).toBe('use the blue one');
    }
    await act(async () => { recorded(); });
    if (back) {
      await act(async () => { link('/health'); });
      await vi.waitFor(() => expect(line('desk-memory')).toBeTruthy());
    }
    await press(button());
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('AC7 while a write command runs, it shows why and restarts neither', async () => {
    held.refused = { code: 'writing', message: 'Desk is still running a command. Try again once it has finished.' };
    await open();
    await press(button());
    const d = await dialog();
    expect(d.textContent).toContain("Desk didn't restart");
    expect(d.textContent).toContain('Desk is still running a command. Try again once it has finished.');
    expect(within(d).queryByRole('button', { name: 'Restart Desk' })).toBeNull();
    expect([posted, window.desk.restart.mock.calls]).toEqual([[], []]);
  });

  it('AC8 a restart the server refuses leaves the app open and shows the reason', async () => {
    await open();
    answers = [refusal('job', "macOS isn't running Desk's server as its own job.")];
    await press(button());
    expect((await dialog()).textContent).toContain("macOS isn't running Desk's server as its own job.");
    expect(window.desk.restart).not.toHaveBeenCalled();
  });

  it('AC8 one macOS then fails shows its reason, and a later outage is not taken for a restart', async () => {
    window.desk.restart = vi.fn(async () => { held.failed = "macOS didn't restart Desk's server: Could not find service"; return false; });
    await open();
    await press(button());
    expect((await dialog()).textContent).toContain("macOS didn't restart Desk's server: Could not find service");
    expect(restartAsked()).toBe(false);
    expect(button()).toBeTruthy();
  });

  it('AC8 one that fails once another screen is open is still said, there', async () => {
    let refuse;
    window.desk.restart = vi.fn(() => new Promise((r) => { refuse = () => { held.failed = "macOS didn't restart Desk's server: Could not find service"; r(false); }; }));
    const { rerender } = await open();
    await press(button());
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalledTimes(1));
    rerender(inDesk(<p>Inbox</p>));
    await act(async () => { refuse(); });
    expect((await dialog()).textContent).toContain("macOS didn't restart Desk's server: Could not find service");
    await press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('an app too old to restart itself says what to do, and the server is left alone', async () => {
    delete window.desk.restart;
    await open();
    await press(button());
    expect((await dialog()).textContent).toContain('Quit Desk and open it again.');
    expect(posted).toEqual([]);
  });

  it('AC9 over the budget, the memory row offers the same button as well as the command to copy', async () => {
    held.over = true;
    await open();
    expect(within(line('memory')).getByRole('button', { name: `Copy ${COMMAND}` })).toBeTruthy();
    await press(button('memory'));
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalledTimes(1));
  });

  it('is off, with the reason, while the server is down', async () => {
    render(<Writes.Provider value={blockedIn('unreachable')}><Health snapshot={{ at: AT }} get={get} /></Writes.Provider>);
    await vi.waitFor(() => expect(line('desk-memory')).toBeTruthy());
    expect(button().disabled).toBe(true);
  });

  it('the window says Desk is restarting, with no server-down card, once the server it asked goes', async () => {
    vi.stubGlobal('caches', undefined);
    let up = true, stream = null;
    class Events { constructor() { stream = this; } addEventListener() {} close() {} }
    const all = async (url, options) => {
      if (!up) throw new TypeError('Failed to fetch');
      if (url === '/api/setup') return json({ installed: true, checkout: '~/desk', repos: 1, found: [] });
      if (url === '/api/snapshot') return json({ at: AT, repos: [] });
      return get(url, options);
    };
    window.desk.onDeepLink = (fn) => fn('/health');
    render(<App deps={{ get: all, Events, desk: window.desk }} />);
    await vi.waitFor(() => expect(line('desk-memory')?.textContent).toMatch(/ MB/));
    await press(button());
    await vi.waitFor(() => expect(window.desk.restart).toHaveBeenCalled());
    up = false;
    stream.onopen();
    await act(async () => { stream.onerror(); });
    await vi.waitFor(() => expect(document.querySelector('[data-banner="restarting"]')?.textContent).toContain('Desk is restarting. Reconnecting…'));
    expect(screen.queryByText("Desk can't reach its local server")).toBeNull();
    vi.unstubAllGlobals();
  });
});
