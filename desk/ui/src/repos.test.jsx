import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Repos } from './repos.jsx';
import { LIVE_SESSION } from './queue.jsx';
import { readAgain } from './resources.js';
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
      .toEqual(['Repo', 'Last pass', 'Run', 'Ready', 'Merging', 'Wait', 'Needs you', 'Done', 'Workers']);
    expect(screen.getByRole('columnheader', { name: 'Needs you' }).getAttribute('aria-sort')).toBe('descending');
    const cells = (id) => [...rowOf(id).children].map((td) => td.textContent);
    expect(cells('acme__desk-skills')).toEqual(['desk-skillsacme', '● supervisor · just now', '4', '17', '2', '14', '–', '90no date yet', '4 of 3012 ready, no free slot12 ready, no free slotDS-606 is running and collides with 12 ready tickets, so they wait for it. Raising workers won’t help until DS-606 finishes.']);
    expect(cells('acme__ai-agents').slice(2, 8)).toEqual(['3', '3', '0', '14', '◆ 6+17 put off', '141all by Mon 18:32']);
  });

  it('the totals count every repo listed, and the callout how many queues have tickets ready', async () => {
    const go = vi.fn();
    render(<Repos path="/repos" go={go} snapshot={{ at: ago(0), repos: HOME.repos, needs_you: { count: 25 } }} routes={{ inbox: () => null }} get={async () => json(HOME)} />);
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    expect([...document.querySelectorAll('[data-totals] [data-figure]')].map((f) => [f.dataset.figure, f.querySelector('dd').textContent]))
      .toEqual([['repos', '5'], ['running', '7'], ['ready', '20'], ['needs_you', '25']]);
    expect(document.querySelector('[data-callout-ready] b').textContent).toBe('20 ready across 2 queues');
    fireEvent.click(screen.getByRole('button', { name: 'Inspect holds' }));
    expect(go).toHaveBeenCalledWith('/inbox');
  });

  it('with nothing ready there is no callout', async () => {
    open({ ...HOME, repos: [row('desk-skills')] });
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    expect(document.querySelector('[data-callout-ready]')).toBeNull();
  });

  it('the search finds a repo by its name, its owner or a batch of its, and offers to clear one that finds none', async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    const listed = () => [...document.querySelectorAll('tbody [data-repo]')].map((r) => r.dataset.repo);
    const find = (value) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search repositories' }), { target: { value } });
    find('Studia');
    expect(listed()).toEqual(['acme__studia-web', 'acme__studia-zendesk']);
    expect(document.querySelector('[data-results]').textContent).toBe('2 results');
    find('ds-631');
    expect(listed()).toEqual(['acme__desk-skills', 'acme__desk-skills:DS-631']);
    find('acme/');
    expect(document.querySelector('[data-results]').textContent).toBe('5 results');
    find('nothing');
    expect(listed()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(document.querySelector('[data-results]').textContent).toBe('5 results');
  });

  it('with no snapshot and no answer, no figure is given and no repo is said to be missing', async () => {
    render(<Repos path="/repos" go={vi.fn()} snapshot={null} sized get={async () => { throw new Error('down'); }} />);
    expect((await screen.findByRole('alert')).textContent).toBe("The server didn't answer.");
    expect([...document.querySelectorAll('[data-totals] dd')].map((d) => d.textContent)).toEqual(['—', '—', '—', '—']);
    expect(document.body.textContent).not.toContain('No repos set up yet');
  });

  it("a repo's running workers open the Workers screen, not its Queue", async () => {
    const go = vi.fn();
    render(<Repos path="/repos" go={go} snapshot={{ at: ago(0), repos: HOME.repos }} routes={{ workers: () => null }} get={async () => json(HOME)} />);
    fireEvent.click(within(cell('acme__ai-agents', 'workers')).getByRole('button', { name: 'View 3 of 3' }));
    expect(go.mock.calls).toEqual([['/workers']]);
    expect(within(cell('acme__studia-zendesk', 'workers')).queryByRole('button')).toBeNull();
  });

  it('AC2 sorts by needs-you, most first, then by running, each batch under its repo', async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    expect([...document.querySelectorAll('tbody [data-repo]')].map((r) => r.dataset.repo))
      .toEqual(['acme__studia-web', 'acme__ai-agents', 'acme__studia-zendesk', 'acme__desk-skills', 'acme__desk-skills:DS-631', 'acme__forewatt']);
  });

  it('AC3 desk-skills with 12 ready and no free slot shows the callout, whose card names DS-606 and opens by keyboard focus too', async () => {
    open();
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    const callout = within(cell('acme__desk-skills', 'workers')).getByRole('button', { name: '12 ready, no free slot' });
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
    await waitFor(() => expect(rowOf('acme__forewatt')).toBeTruthy());
    const callout = within(cell('acme__desk-skills', 'workers')).getByRole('button', { name: '2 ready, no free slot' });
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
    expect(rowOf('acme__forewatt').firstElementChild.textContent).toBe('forewattacme');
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

describe('while it loads, nothing drawn is moved', () => {
  const OPS = { merge: { line: 'merged in 2h', note: 'note', stages: [], rows: [] }, parked: { line: 'parked 3h', weeks: [] } };
  const FIRST = HOME.repos.map((r) => ({ ...r, ready: 0, workers: { ...r.workers, ready_no_place: 0 } }));
  const SNAP = { at: ago(0), repos: HOME.repos, needs_you: { count: 25 }, machine: { cap: 30, room: 25 } };
  // Each read is answered when the test says: answer(url, body), or with no body, none came.
  function load(first) {
    const waits = new Map();
    const get = vi.fn((url) => new Promise((ok, no) => { waits.set(url, { ok, no }); }));
    const at = (props) => <Repos path="/repos" go={vi.fn()} get={get} {...props} />;
    const { rerender } = render(at(first));
    // A read asked for again has gone out by the time `show` ends.
    return { show: (props) => act(async () => rerender(at(props))),
      answer: (url, body) => act(async () => { const w = waits.get(url); if (body) w.ok(json(body)); else w.no(new Error('down')); }) };
  }
  const search = () => screen.queryByRole('searchbox');
  const callout = () => document.querySelector('[data-callout-ready]');
  const table = () => document.querySelector('thead');
  const folds = () => document.querySelector('[data-fold]');
  const held = () => document.querySelector('[data-totals] + [data-hold]');
  const subs = () => [...document.querySelectorAll('[data-totals] dt span')].map((x) => x.textContent);

  it('AC1 AC3 with neither read, the totals and one place are held, and what is under them comes with its size', async () => {
    const { show, answer } = load({ snapshot: null, sized: false });
    await answer('/api/levers/ops', OPS);
    expect([held(), search(), callout(), table(), folds()].map(Boolean)).toEqual([true, false, false, false, false]);
    // The repos first: the totals' second lines are still to come.
    await answer('/api/repos', HOME);
    expect([held(), search(), callout(), table(), folds()].map(Boolean)).toEqual([true, false, false, false, false]);
    expect(subs()).toEqual([]);
    await show({ snapshot: SNAP, sized: true });
    expect([held(), search(), callout(), table(), folds()].map(Boolean)).toEqual([false, true, true, true, true]);
    expect(subs()).toEqual(['cap 30 · room for 25 more', '15 with no free slot']);
  });

  it('AC2 with nothing ready, the search waits for the totals too', async () => {
    const { show } = load({ snapshot: null, sized: false });
    expect([held(), search()].map(Boolean)).toEqual([true, false]);
    await show({ snapshot: { ...SNAP, repos: FIRST }, sized: true });
    expect([held(), search(), callout(), table()].map(Boolean)).toEqual([false, true, false, true]);
  });

  it("AC3 merge time waits for the repos under a snapshot's table, which is then drawn afresh with the search kept", async () => {
    const { answer } = load({ snapshot: { ...SNAP, repos: FIRST } });
    await answer('/api/levers/ops', OPS);
    expect([search(), table(), folds()].map(Boolean)).toEqual([true, true, false]);
    const was = { search: search(), table: table() };
    was.search.focus();
    fireEvent.change(was.search, { target: { value: 'acme' } });
    await answer('/api/repos', HOME);
    expect([callout(), folds()].map(Boolean)).toEqual([true, true]);
    expect([was.search.isConnected, was.table.isConnected]).toEqual([false, false]);
    expect([document.activeElement === search(), search().value]).toEqual([true, 'acme']);
  });

  it('AC4 a read that fails shows its error over the last snapshot, and merge time under them', async () => {
    const { answer } = load({ snapshot: SNAP });
    await answer('/api/levers/ops', OPS);
    const was = search();
    await answer('/api/repos');
    expect(screen.getByRole('alert').textContent).toBe("The server didn't answer. The table shows the last snapshot.");
    expect([was.isConnected, !!rowOf('acme__desk-skills'), !!folds()]).toEqual([false, true, true]);
  });

  it('a fold left open stays open when the repos, read after a failure, draw it afresh', async () => {
    const { show, answer } = load({ snapshot: SNAP });
    await answer('/api/levers/ops', OPS);
    await answer('/api/repos');
    const was = folds();
    was.open = true;
    await act(async () => { fireEvent(was, new Event('toggle')); });
    await show({ snapshot: { ...SNAP, repos: [...FIRST] } });
    // Read again, and not answered yet.
    expect([screen.queryByRole('alert'), folds()?.open]).toEqual([null, true]);
    await answer('/api/repos', { ...HOME, repos: FIRST });
    expect([screen.queryByRole('alert'), callout(), was.isConnected, folds().open]).toEqual([null, null, false, true]);
  });

  it('with no snapshot, the search and merge time stay while repos that failed are read again', async () => {
    const { answer } = load({ snapshot: null, sized: true });
    await answer('/api/levers/ops', OPS);
    await answer('/api/repos');
    expect([!!screen.queryByRole('alert'), !!search(), !!folds()]).toEqual([true, true, true]);
    await act(async () => { readAgain('/api/repos'); });
    expect([!!screen.queryByRole('alert'), !!search(), !!folds(), held()]).toEqual([false, true, true, null]);
  });

  it('once the repos are read, a callout that comes or goes leaves the table and the folds in place', async () => {
    const { show, answer } = load({ snapshot: SNAP });
    await answer('/api/levers/ops', OPS);
    await answer('/api/repos', HOME);
    const was = { table: table(), folds: folds() };
    await show({ snapshot: { ...SNAP, repos: [...FIRST] } });
    await answer('/api/repos', { ...HOME, repos: FIRST });
    expect([callout(), table() === was.table, folds() === was.folds]).toEqual([null, true, true]);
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
