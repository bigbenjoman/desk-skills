import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Repos } from './repos.jsx';
import { LIVE_SESSION } from './queue.jsx';
import { json } from './test-server.js';

const NOW = Date.now();
const ago = (min) => new Date(NOW - min * 60000).toISOString();

// One of desk-q's home view rows (desk-q-model.mjs repoFigures), on a live supervisor that passed just now.
const row = (name, more = {}) => ({
  id: `acme__${name}`, slug: `acme__${name}`, name, error: null, live: true, last_pass_at: ago(0), last_pass: '● supervisor · just now',
  running: 0, ready: 0, merging: 0, waiting: 0, needs_you: 0, put_off: 0, for_session: 0, done: 0,
  workers: { running: 0, allowed: 4, cap: 30, ready_no_place: 0 }, all_done_by: 'no date yet', wait_cause: null, batches: [],
  production_broken: [], jira_browse: null, supervisor_off: false, run_by: 'supervisor', no_slot_holders: [], ...more,
});

// Four configured repos and one whose setup was never finished.
const HOME = {
  repos: [
    row('desk-skills', { running: 4, ready: 17, merging: 2, waiting: 14, done: 90, workers: { running: 4, allowed: 30, cap: 30, ready_no_place: 12 },
      no_slot_holders: [{ key: 'DS-606', ready: 12, state: 'running' }], batches: [{ id: 'acme__desk-skills:DS-631', name: 'desk-skills:DS-631', running: 0, needs_you: 0 }] }),
    row('studia-web', { live: false, supervisor_off: true, last_pass_at: ago(125), last_pass: '✕ supervisor off · 2h 5m', needs_you: 14, waiting: 59, done: 36 }),
    row('studia-zendesk', { needs_you: 5, waiting: 15, done: 8 }),
    row('ai-agents', { needs_you: 6, put_off: 17, running: 3, ready: 3, waiting: 14, done: 141, run_by: 'session', last_pass: '● session · just now',
      all_done_by: 'Mon 18:32', workers: { running: 3, allowed: 3, cap: 3, ready_no_place: 3 } }),
  ],
  no_batch: [],
  not_set_up: [{ slug: 'acme__forewatt', name: 'forewatt' }],
};

function open(home = HOME) {
  const get = vi.fn(async (url) => (url === '/api/repos' ? json(home) : json({ error: { code: 'not_found', message: 'No such route.' } }, 404)));
  const go = vi.fn();
  render(<Repos path="/repos" go={go} snapshot={{ at: ago(0), repos: home.repos, needs_you: { count: 25 } }} get={get} />);
  return { get, go };
}
const rowOf = (id) => document.querySelector(`[data-repo="${id}"]`);
const cell = (id, name) => rowOf(id).querySelector(`[data-cell="${name}"]`);

afterEach(cleanup);

describe('the Repos table', () => {
  it("AC1 has one row per repo with desk-q's home figures in every column", async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    expect([...document.querySelectorAll('thead th')].map((th) => th.textContent))
      .toEqual(['Repo', 'Last pass', 'Run', 'Ready', 'Merging', 'Wait', 'Needs you ↓', 'Done', 'All done by', 'Workers']);
    const cells = (id) => [...rowOf(id).children].map((td) => td.textContent);
    expect(cells('acme__desk-skills')).toEqual(['acme/desk-skills', '● supervisor · just now', '4', '17', '2', '14', '–', '90', 'no date yet', '4 of 3012 ready, no free slot12 ready, no free slotDS-606 is running and collides with 12 ready tickets, so they wait for it. Raising workers won’t help until DS-606 finishes.']);
    expect(cells('acme__ai-agents').slice(2, 9)).toEqual(['3', '3', '0', '14', '◆ 6+17 put off', '141', 'Mon 18:32']);
  });

  it('AC2 sorts by needs-you, most first, then by running, each batch under its repo', async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    expect([...document.querySelectorAll('tbody [data-repo]')].map((r) => r.dataset.repo))
      .toEqual(['acme__studia-web', 'acme__ai-agents', 'acme__studia-zendesk', 'acme__desk-skills', 'acme__desk-skills:DS-631', 'acme__forewatt']);
  });

  it('AC3 desk-skills with 12 ready and no free slot shows the callout, whose card names DS-606 and opens by keyboard focus too', async () => {
    open();
    const callout = within(await waitFor(() => cell('acme__desk-skills', 'workers'))).getByRole('button', { name: '12 ready, no free slot' });
    const card = document.getElementById(callout.getAttribute('aria-describedby'));
    expect(card.textContent).toBe('12 ready, no free slotDS-606 is running and collides with 12 ready tickets, so they wait for it. Raising workers won’t help until DS-606 finishes.');
    // It is the callout's description, and the callout takes keyboard focus, so the card is reached without a pointer.
    expect(card.getAttribute('role')).toBe('tooltip');
    expect(callout.parentElement.contains(card)).toBe(true);
    callout.focus();
    expect(document.activeElement).toBe(callout);
  });

  it('a holder that is not running is not said to be running', async () => {
    const holders = [{ key: 'DS-606', ready: 2, state: 'waiting' }];
    open({ ...HOME, repos: [row('desk-skills', { ready: 2, workers: { running: 0, allowed: 4, cap: 30, ready_no_place: 2 }, no_slot_holders: holders })] });
    const callout = within(await waitFor(() => cell('acme__desk-skills', 'workers'))).getByRole('button', { name: '2 ready, no free slot' });
    expect(document.getElementById(callout.getAttribute('aria-describedby')).textContent)
      .toBe('2 ready, no free slotDS-606 collides with 2 ready tickets, so they wait for it. Raising workers won’t help until DS-606 finishes.');
  });

  it('AC4 studia-web with its supervisor off two hours is muted and says so', async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    expect(rowOf('acme__studia-web').dataset.muted).toBe('');
    expect(cell('acme__studia-web', 'last-pass').textContent).toBe('○ supervisor off · last pass 2h ago');
    expect(rowOf('acme__desk-skills').dataset.muted).toBeUndefined();
  });

  it("AC5 a live Claude session running ai-agents' batch reads as a live session", async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    const c = cell('acme__ai-agents', 'last-pass');
    expect(c.textContent).toBe('● live session · /desk-autopilot');
    expect(c.firstElementChild.title).toBe(LIVE_SESSION);
  });

  it('AC6 a repo whose desk config is missing reads as not set up', async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    expect(cell('acme__forewatt', 'last-pass').textContent).toBe('◌ not set up');
    expect(rowOf('acme__forewatt').firstElementChild.textContent).toBe('acme/forewatt');
  });

  it("AC7 clicking desk-skills' row opens its Queue, and a batch's row its batch's", async () => {
    const { go } = open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    fireEvent.click(rowOf('acme__desk-skills').children[2]);
    expect(go).toHaveBeenLastCalledWith('/repos/acme__desk-skills');
    fireEvent.click(within(rowOf('acme__desk-skills:DS-631')).getByRole('button', { name: 'desk-skills:DS-631' }));
    expect(go).toHaveBeenLastCalledWith('/repos/acme__desk-skills:DS-631');
    // The callout explains; it opens nothing.
    go.mockClear();
    fireEvent.click(screen.getAllByRole('button', { name: '12 ready, no free slot' })[0]);
    expect(go).not.toHaveBeenCalled();
  });

  it("draws the live snapshot's rows until the server answers, and says when it can't", async () => {
    const get = vi.fn(async () => { throw new Error('down'); });
    render(<Repos path="/repos" go={vi.fn()} snapshot={{ at: ago(0), repos: HOME.repos }} get={get} />);
    expect(rowOf('acme__desk-skills')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toBe("The server didn't answer. The table shows the last snapshot.");
  });

  it('reads the table again once per repo event, not for a tickets or machine-wide event', async () => {
    const get = vi.fn(async () => json(HOME));
    const snap = { at: ago(0), repos: HOME.repos, no_batch: [], tickets: {}, needs_you: { count: 25 } };
    const { rerender } = render(<Repos path="/repos" go={vi.fn()} snapshot={snap} get={get} />);
    const show = (s) => rerender(<Repos path="/repos" go={vi.fn()} snapshot={s} get={get} />);
    const reads = () => get.mock.calls.filter(([u]) => u === '/api/repos').length;
    await waitFor(() => expect(reads()).toBe(1));
    // A `tickets` event, then a `home` event whose no_batch list is a new array with the same names.
    const ticketsMoved = { ...snap, tickets: { acme__x: [{ key: 'X-1' }] } };
    show(ticketsMoved);
    show({ ...ticketsMoved, no_batch: [], needs_you: { count: 26 } });
    await act(async () => {});
    expect(reads()).toBe(1);
    // A `repo` event.
    show({ ...ticketsMoved, no_batch: [], repos: HOME.repos.map((r, i) => (i === 0 ? { ...r, ready: 18 } : r)) });
    await waitFor(() => expect(reads()).toBe(2));
    await act(async () => {});
    expect(reads()).toBe(2);
  });
});

describe('the Needs-you cell (DS-1044)', () => {
  const home = { ...HOME, repos: HOME.repos.map((r) => (r.name === 'desk-skills' ? { ...r, needs_you: 3 } : r)) };
  const mount = (routes) => {
    const get = vi.fn(async (url) => (url === '/api/repos' ? json(home) : json({}, 404)));
    const go = vi.fn();
    render(<Repos path="/repos" go={go} snapshot={{ at: ago(0), repos: home.repos }} routes={routes} get={get} />);
    return go;
  };

  it('AC3 clicking the desk-skills row\'s Needs-you cell opens the Inbox filtered to desk-skills, not its Queue', () => {
    const go = mount({ inbox: () => null });
    fireEvent.click(within(cell('acme__desk-skills', 'needs')).getByRole('button', { name: '◆ 3' }));
    expect(go.mock.calls).toEqual([['/inbox/repo/desk-skills']]);
    go.mockClear();
    fireEvent.click(cell('acme__desk-skills', 'needs'));
    expect(go.mock.calls).toEqual([['/inbox/repo/desk-skills']]);
  });

  it('until the Inbox exists, the cell is no link and opens the Queue as the rest of the row does', () => {
    const without = mount({});
    expect(within(cell('acme__desk-skills', 'needs')).queryByRole('button')).toBeNull();
    fireEvent.click(cell('acme__desk-skills', 'needs'));
    expect(without).toHaveBeenCalledWith('/repos/acme__desk-skills');
  });
});
