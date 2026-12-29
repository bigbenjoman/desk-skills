import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { ROUTES, SCREENS } from './routes.js';
import { client } from './resources.js';
import { json } from './test-server.js';
import { TicketPage } from './ticket.jsx';
import { NO_LOG_YET, Workers, idleLine, stopOutcome } from './workers.jsx';

// The live view is drawn and its log not yet backfilled: its place held, no "Reading…" line (DS-1732).
const logPending = () => waitFor(() => expect(document.querySelector('[data-log-pending]')).toBeTruthy());

const NO_STOP = 'To stop a worker, use /desk-reboot or the terminal. Desk has no safe stop button yet.';

const NOW = new Date(2026, 10, 28, 10, 2, 0).getTime();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const at = (h, m) => new Date(2026, 10, 28, h, m).toISOString();
const SLUG = 'bigbenjoman__desk-skills';
const SNAP = { at: iso(0), rev: 1, machine: { running: 7, cap: 30, room: 7, avail_gib: 27.5 }, needs_you: { count: 0 },
  repos: [{ id: SLUG, slug: SLUG, name: 'desk-skills', error: null, running: 7, needs_you: 0, batches: [], production_broken: [], jira_browse: null }], no_batch: [], tickets: {} };

// A running worker as GET /api/workers gives it.
const worker = (key, more = {}) => ({ slug: SLUG, repo: 'desk-skills', key, title: `${key} title`, stage: { label: '3/9 implement', at: iso(15 * 60e3) },
  spawned_at: iso(134 * 60e3), model: 'claude-opus-5-5', effort: 'high', subscription: 'ben@studia.example', idle_passes: 0, fix_try: null,
  log_at: iso(4000), log: `~/.desk-autopilot/${SLUG}/logs/${key}.log`, port: 4831, ...more });
const SEVEN = ['DS-676', 'DS-677', 'DS-678', 'DS-679', 'DS-680', 'DS-681', 'DS-682'].map((k) => worker(k));

// The server: `read` is GET /api/workers; `streams` each EventSource the window opened, and `send` a frame on all of them.
function server(read = { workers: SEVEN, ready: [], next_pass_at: null }, more = {}) {
  const s = { streams: [] };
  s.get = vi.fn(async (url) => {
    if (url === '/api/workers') return json(read);
    if (url === '/api/setup') return json({ installed: true, checkout: '~/studia/desk-skills', repos: 1, found: [] });
    if (url === '/api/snapshot') return json(SNAP);
    for (const [k, v] of Object.entries(more)) if (url.startsWith(k)) return json(v);
    return json({ error: { code: 'not_found', message: 'No such route.' } }, 404);
  });
  s.Events = class {
    constructor(url) { this.url = url; this.on = {}; s.streams.push(this); }
    addEventListener(name, f) { this.on[name] = f; }
    close() { this.closed = true; }
  };
  s.send = (event, data) => act(() => { for (const es of s.streams) if (!es.closed) es.on[event]?.({ data: JSON.stringify(data) }); });
  // Many frames in one act, as a burst the stream reads at once: each is still applied in turn, in one render.
  s.sendAll = (event, list) => act(() => { for (const data of list) for (const es of s.streams) if (!es.closed) es.on[event]?.({ data: JSON.stringify(data) }); });
  return s;
}
const ID = `${SLUG}/DS-676`;
const tool = (id, name, summary, ago = 60e3) => ({ kind: 'tool', id, name, summary, at: iso(ago) });
// A line of the worker's text: a kept event with no button, so a window of 2000 stays quick to query in jsdom.
const said = (text, ago = 60e3) => ({ kind: 'text', text, at: iso(ago) });

function grid(read) {
  const s = server(read);
  const go = vi.fn();
  render(<Workers path="/workers" go={go} snapshot={SNAP} get={s.get} Events={s.Events} />);
  return { ...s, go };
}
function focused(read = { workers: [worker('DS-676')], ready: [], next_pass_at: null }, more = {}) {
  const s = server(read, more);
  const go = vi.fn();
  render(<Workers path="/workers/desk-skills/DS-676" go={go} snapshot={SNAP} get={s.get} Events={s.Events} />);
  return { ...s, go };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the Workers grid', () => {
  it('AC1: the header counts the running workers against the cap, and each has a tile with its key, repo, stage and time in stage', async () => {
    grid();
    await screen.findByText('DS-682');
    expect(screen.getByRole('heading', { name: 'Workers' })).toBeTruthy();
    expect(document.querySelector('[data-header-line]').textContent).toBe('7 running · machine cap 30 · 27.5 GiB free');
    const tiles = [...document.querySelectorAll('[data-worker]')];
    expect(tiles.map((t) => t.dataset.worker)).toEqual(SEVEN.map((w) => w.key));
    const t = within(tiles[0]);
    expect(t.getByText('desk-skills')).toBeTruthy();
    expect(t.getByText('3/9 Implement')).toBeTruthy();
    expect(t.getByText('15m in stage')).toBeTruthy();
    expect(t.getByText('2h 14m total')).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Worker', 'Repository', 'Ticket', 'Stage', 'Signal', 'Executor', 'Actions']);
  });

  it('the list watches every running worker\'s log on one stream', async () => {
    const s = grid();
    await screen.findByText('DS-682');
    expect(s.streams).toHaveLength(1);
    expect(s.streams[0].url).toBe(`/api/events?watch=${SEVEN.map((w) => encodeURIComponent(`${SLUG}/${w.key}`)).join(',')}`);
  });

  it('AC2: DS-676\'s row shows its stage and last activity from its log, and its model, effort and subscription', async () => {
    const s = grid();
    await screen.findByText('DS-682');
    s.send('backfill', { key: ID, round: 1, log_at: iso(4000), events: [
      { kind: 'stage', label: '4/9 verify', at: iso(3 * 60e3) }, tool('b', 'Edit', 'skills/desk-pr/scripts/stitch.mjs', 70e3),
    ] });
    const tile = within(document.querySelector('[data-worker="DS-676"]'));
    expect(tile.getByText('4/9 Verify')).toBeTruthy();
    expect(tile.getByText('3m in stage')).toBeTruthy();
    expect(tile.getByText('4 s ago')).toBeTruthy();
    expect(tile.getByText('opus · high')).toBeTruthy();
    expect(tile.getByText('ben@studia.example')).toBeTruthy();
  });

  it('DS-1881 AC3: a log arriving fills its row in place, every row and column keeping its size', async () => {
    const s = grid();
    await screen.findByText('DS-682');
    const rows = [...document.querySelectorAll('[data-worker] > tr')];
    // jsdom does no layout, so the rules are read as written: rows of one height, cells cut to fixed columns.
    expect(new Set(rows.map((r) => r.className.includes('h-16')))).toEqual(new Set([true]));
    expect(screen.getByRole('table', { name: 'Workers' }).className).toContain('table-fixed');
    s.send('backfill', { key: ID, round: 1, log_at: iso(4000), events: [{ kind: 'stage', label: '4b/9 self-review', at: iso(60e3) }, said('one')] });
    expect([...document.querySelectorAll('[data-worker] > tr')]).toEqual(rows);
    expect(rows[0].querySelector('[data-stage]').textContent).toBe('4b/9 Self-review');
  });

  it('DS-1881 AC3: what a read leaves out is labelled in its row, and no other row moves', async () => {
    grid({ workers: [worker('DS-676', { title: null, stage: null, spawned_at: null, model: null, effort: null, subscription: null, log_at: null }), worker('DS-677')], ready: [], next_pass_at: null });
    await screen.findByText('DS-677');
    const cells = [...document.querySelectorAll('[data-worker="DS-676"] td')].map((c) => c.textContent);
    expect(cells.slice(1, 5)).toEqual(['Title not reportedStart not reported', 'Not reported yet', '●No signal yet', 'Model unknown · effort unknownSubscription unknown']);
    expect(document.querySelector('[data-worker="DS-677"] [data-stage]').textContent).toBe('3/9 Implement');
  });

  it('DS-1881 AC3: a list still unread holds a row for each worker the snapshot counts', async () => {
    const s = server();
    s.get.mockImplementation(() => new Promise(() => {}));
    client.clear();
    render(<Workers path="/workers" go={vi.fn()} snapshot={SNAP} get={s.get} Events={s.Events} />);
    expect(document.querySelectorAll('[data-held-rows] tr')).toHaveLength(7);
    expect(screen.queryByText(/No worker is running/)).toBeNull();
  });

  it('DS-1974 AC1: the repo tabs and the closing line wait for the snapshot, the tabs then keep their order, and the line waits for the list too', async () => {
    client.clear();
    const s = server({ workers: [worker('SV-1', { slug: 'acme__web', repo: 'web' })], ready: [], next_pass_at: null });
    const WEB = { ...SNAP.repos[0], id: 'acme__web', slug: 'acme__web', name: 'web' };
    const page = (snapshot, get = s.get) => <Workers path="/workers" go={vi.fn()} snapshot={snapshot} get={get} Events={s.Events} />;
    const tabs = () => within(screen.getByRole('navigation', { name: 'Workers by repository' })).getAllByRole('button').map((b) => b.textContent);
    const closing = () => document.querySelector('[data-capacity]');
    const { rerender } = render(page(null));
    await screen.findByText('SV-1');
    expect([tabs(), closing()]).toEqual([['All workers'], null]);
    rerender(page({ ...SNAP, repos: [...SNAP.repos, WEB] }));
    expect(tabs()).toEqual(['All workers', 'desk-skills', 'web']);
    const was = closing();
    expect(was).toBeTruthy();
    rerender(page({ ...SNAP, repos: [WEB, ...SNAP.repos], machine: { ...SNAP.machine, avail_gib: 9.5 } }));
    expect(tabs()).toEqual(['All workers', 'desk-skills', 'web']);
    // The figure in it pushes the links after it along, so the line is drawn afresh.
    expect(was.isConnected).toBe(false);
    cleanup();
    client.clear();
    render(page(SNAP, () => new Promise(() => {})));
    expect(closing()).toBeNull();
  });

  it('DS-1974 AC1: with no worker running, the closing line is drawn afresh when the line over it says something new', async () => {
    client.clear();
    const list = { workers: [], ready: [{ repo: 'desk-skills', count: 2 }], next_pass_at: null };
    const s = server(list);
    const page = (running) => <Workers path="/workers" go={vi.fn()} snapshot={{ ...SNAP, machine: { ...SNAP.machine, running } }} get={s.get} Events={s.Events} />;
    const { rerender } = render(page(0));
    await screen.findByText(/2 tickets are ready in desk-skills/);
    const was = document.querySelector('[data-capacity]');
    list.ready = [...list.ready, { repo: 'web', count: 1 }];
    rerender(page(1));
    await screen.findByText(/1 in web/);
    expect([was.isConnected, !!document.querySelector('[data-capacity]')]).toEqual([false, true]);
  });

  it('DS-1881: a repo\'s tab lists its workers alone, and the search, the stage filter and Clear filters narrow and restore them', async () => {
    const list = { workers: [worker('DS-676'), worker('DS-677', { stage: { label: '4/9 verify', at: iso(60e3) } }), worker('SV-1', { slug: 'acme__web', repo: 'web' })], ready: [], next_pass_at: null };
    const s = server(list);
    const go = vi.fn();
    const view = (path) => <Workers path={path} go={go} snapshot={SNAP} get={s.get} Events={s.Events} />;
    const keys = () => [...document.querySelectorAll('[data-worker]')].map((r) => r.dataset.worker);
    const { rerender } = render(view('/workers'));
    await screen.findByText('SV-1');
    fireEvent.click(screen.getByRole('button', { name: 'web' }));
    expect(go).toHaveBeenCalledWith('/workers/web');
    rerender(view('/workers/desk-skills'));
    expect(keys()).toEqual(['DS-676', 'DS-677']);
    expect(screen.getByRole('button', { name: 'desk-skills' }).getAttribute('aria-current')).toBe('page');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter workers by stage' }), { target: { value: '4/9 Verify' } });
    expect(keys()).toEqual(['DS-677']);
    expect(document.querySelector('[data-results]').textContent).toBe('1 result');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search workers' }), { target: { value: 'nothing' } });
    expect(keys()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(keys()).toEqual(['DS-676', 'DS-677']);
  });

  it('DS-1881 AC3: free memory not read is said to be unknown', async () => {
    const s = server();
    const draw = (machine) => <Workers path="/workers" go={vi.fn()} routes={{ health: () => null }} snapshot={{ ...SNAP, machine }} get={s.get} Events={s.Events} />;
    const { rerender } = render(draw(SNAP.machine));
    await screen.findByText('DS-682');
    const said = () => document.querySelector('[data-capacity]').textContent;
    expect(said()).toBe('Running counts describe this snapshot. Host headroom is 27.5 GiB. Check capacity →');
    rerender(draw({ running: 7, cap: 30 }));
    expect(said()).toBe('Running counts describe this snapshot. Host headroom is unknown. Check capacity →');
  });

  it('AC3: a worker with no activity for over 10 minutes and two idle passes says it may be stuck, and offers Look closer', async () => {
    const { go } = grid({ workers: [worker('DS-676', { idle_passes: 2, log_at: iso(14 * 60e3 + 5000) })], ready: [], next_pass_at: null });
    const tile = await screen.findByText('DS-676').then((el) => el.closest('[data-worker]'));
    expect(tile.hasAttribute('data-stuck')).toBe(true);
    expect(within(tile).getByText('May be stuck')).toBeTruthy();
    expect(within(tile).getByText('No activity for 14 min')).toBeTruthy();
    fireEvent.click(within(tile).getByRole('button', { name: 'Look closer' }));
    expect(go).toHaveBeenCalledWith('/workers/desk-skills/DS-676');
  });

  it('DS-1851 AC1: a row\'s signal is drawn afresh as it turns to may be stuck', async () => {
    const quiet = (idle_passes) => ({ workers: [worker('DS-676', { idle_passes, log_at: iso(14 * 60e3 + 5000) })], ready: [], next_pass_at: null });
    const reads = [quiet(1), quiet(2)];
    const s = server();
    s.get.mockImplementation(async () => json(reads.length > 1 ? reads.shift() : reads[0]));
    const page = (running) => <Workers path="/workers" go={vi.fn()} snapshot={{ ...SNAP, machine: { ...SNAP.machine, running } }} get={s.get} Events={s.Events} />;
    const { rerender } = render(page(1));
    const line = (await screen.findByText('14 min ago')).closest('td');
    rerender(page(2));
    const stuck = (await screen.findByText('May be stuck')).closest('td');
    expect(stuck).not.toBe(line);
    expect(line.isConnected).toBe(false);
  });

  it('a quiet worker the passes have not seen idle twice is not called stuck', async () => {
    grid({ workers: [worker('DS-676', { idle_passes: 1, log_at: iso(30 * 60e3) })], ready: [], next_pass_at: null });
    const tile = await screen.findByText('DS-676').then((el) => el.closest('[data-worker]'));
    expect(tile.hasAttribute('data-stuck')).toBe(false);
  });

  it('AC10: with no worker running it counts the ready tickets and says when the next pass is', async () => {
    grid({ workers: [], ready: [{ slug: SLUG, repo: 'desk-skills', count: 17 }], next_pass_at: at(10, 11) });
    expect((await screen.findByText(/^No worker is running/)).textContent).toBe('No worker is running. 17 tickets are ready in desk-skills, and the next pass is at 10:11.');
  });

  it('DS-1889: with no worker running, a link goes to what each ticket waits for', async () => {
    const s = server({ workers: [], ready: [{ slug: SLUG, repo: 'desk-skills', count: 17 }], next_pass_at: null }), go = vi.fn();
    render(<Workers path="/workers" go={go} routes={{ models: () => null }} snapshot={SNAP} get={s.get} Events={s.Events} />);
    await screen.findByText(/^No worker is running/);
    fireEvent.click(screen.getByRole('button', { name: 'See what each ticket waits for →' }));
    expect(go).toHaveBeenCalledWith('/models/routing');
  });

  it('AC10: the idle line\'s other forms', () => {
    expect(idleLine({ ready: [], next_pass_at: null })).toBe('No worker is running. Nothing is ready to start.');
    expect(idleLine({ ready: [{ repo: 'desk-skills', count: 1 }, { repo: 'studia-web', count: 3 }], next_pass_at: null }))
      .toBe('No worker is running. 1 ticket is ready in desk-skills and 3 in studia-web.');
  });

  it('DS-743 AC4: each tile that is not stuck has Stop…, and the old no-stop line is gone', async () => {
    grid({ workers: [worker('DS-676'), worker('DS-677', { idle_passes: 2, log_at: iso(14 * 60e3) }), worker('base-main', { base_fix: true })], ready: [], next_pass_at: null });
    await screen.findByText('DS-677');
    const stopOn = (key) => within(document.querySelector(`[data-worker="${key}"]`)).queryByRole('button', { name: 'Stop…' });
    expect([!!stopOn('DS-676'), !!stopOn('DS-677'), !!stopOn('base-main')]).toEqual([true, false, false]);
    expect(screen.queryByText(NO_STOP)).toBeNull();
  });

  it('DS-743 AC2: a tile\'s Stop and hold that exits 0 shows the tile held, with when and its stage', async () => {
    const s = grid();
    await screen.findByText('DS-682');
    const ok = { exit: 0, stdout: 'DS-676 stopped: its worker (pid 48213) ended; committed as 3f9a2c1d8e04 on feat/DS-676-x; DS-676 is held, and starts again only once you let it (needs-you: start)\n', stderr: '',
      before: { state: 'running', held: false, stage: '4/9 verify', at: null }, after: { state: 'parked', held: true, stage: '4/9 verify', at: at(10, 14) } };
    s.get.mockImplementation(async (url, o) => (url.endsWith('/stop') && o?.method === 'POST' ? json(ok) : url === '/api/workers' ? json({ workers: SEVEN.slice(1), ready: [], next_pass_at: null }) : json({}, 404)));
    const tile = document.querySelector('[data-worker="DS-676"]');
    fireEvent.click(within(tile).getByRole('button', { name: 'Stop…' }));
    await act(async () => { fireEvent.click(within(tile).getByRole('button', { name: 'Stop and hold' })); });
    const held = await screen.findByText('held by you at 10:14 · 4/9 Verify');
    expect(held.closest('[data-worker]').dataset.worker).toBe('DS-676');
    expect(held.closest('[data-worker]').hasAttribute('data-held')).toBe(true);
    expect(within(tile).getByText('◆ held')).toBeTruthy();
    expect(within(tile).getByText('Stopped at 10:14. DS-676 is held.')).toBeTruthy();
    expect(s.get.mock.calls.filter(([u]) => u === '/api/workers').length).toBeGreaterThan(1);
  });

  // The grid with a list the test changes, and a way to make it read the list again (a new running count).
  const live = (res) => {
    const s = { list: SEVEN };
    s.get = vi.fn(async (url, o) => (url.endsWith('/stop') && o?.method === 'POST' ? json(res, res.exit === 0 ? 200 : 409)
      : url === '/api/workers' ? json({ workers: s.list, ready: [], next_pass_at: null }) : json({}, 404)));
    const draw = (running) => <Workers path="/workers" go={vi.fn()} snapshot={{ ...SNAP, machine: { ...SNAP.machine, running } }} get={s.get} Events={server().Events} />;
    const { rerender } = render(draw(7));
    s.readAgain = (running) => act(async () => { rerender(draw(running)); });
    s.stop = async (key) => {
      const tile = document.querySelector(`[data-worker="${key}"]`);
      fireEvent.click(within(tile).getByRole('button', { name: 'Stop…' }));
      await act(async () => { fireEvent.click(within(tile).getByRole('button', { name: 'Stop and hold' })); });
    };
    return s;
  };
  const RUNNING = { state: 'running', held: false, stage: '4/9 verify', at: null };

  it('a stop that held nothing keeps no tile once the worker leaves the list', async () => {
    const s = live({ exit: 11, stdout: '', stderr: 'queue: DS-676 has no running worker (it is done): nothing was changed\n', before: RUNNING, after: RUNNING });
    await screen.findByText('DS-682');
    s.list = SEVEN.slice(1);
    await s.stop('DS-676');
    await vi.waitFor(() => expect(document.querySelector('[data-worker="DS-676"]')).toBeNull());
    expect(screen.queryByText(/held/)).toBeNull();
  });

  it('a held worker started again (its spawned_at kept) is shown running, with Stop… and no old result', async () => {
    const s = live({ exit: 0, stdout: 'DS-676 stopped\n', stderr: '', before: RUNNING, after: { state: 'parked', held: true, stage: '4/9 verify', at: at(10, 14) } });
    await screen.findByText('DS-682');
    s.list = SEVEN.slice(1);
    await s.stop('DS-676');
    await screen.findByText('held by you at 10:14 · 4/9 Verify');
    s.list = SEVEN;
    await s.readAgain(8);
    await vi.waitFor(() => expect(document.querySelector('[data-worker="DS-676"]').hasAttribute('data-held')).toBe(false));
    const tile = document.querySelector('[data-worker="DS-676"]');
    expect(within(tile).getByRole('button', { name: 'Stop…' })).toBeTruthy();
    expect(within(tile).queryByText(/Stopped at/)).toBeNull();
    expect(within(tile).getByLabelText('running')).toBeTruthy();
  });
});

describe('a worker paused at a usage limit (DS-1850)', () => {
  const FIVE = { type: 'five_hour', resets_at: at(16, 10) };
  // A log's end at a limit, as the stream marks it: the limit's message, then the result of each session that ended at it.
  const AT_LIMIT = [
    tool('a', 'Bash', 'npm test -- desk/ui/src/workers.test.jsx', 56 * 60e3), { kind: 'output', id: 'a', lines: 214, error: false, offset: 1, round: 1, at: iso(55 * 60e3) },
    { kind: 'text', text: "You've hit your 5-hour limit · resets 4:10pm (Europe/London)", limit: true, at: iso(55 * 60e3) },
    { kind: 'result', ok: false, limit: true, at: iso(55 * 60e3) }, { kind: 'result', ok: false, limit: true, at: iso(54 * 60e3) },
  ];
  // A worker the passes have seen idle since its session ended at the limit.
  const paused = (key, usage_paused = FIVE) => worker(key, { usage_paused, idle_passes: 5, log_at: iso(55 * 60e3) });
  const tileOf = (key) => document.querySelector(`[data-worker="${key}"]`);
  const stateLine = (key) => tileOf(key).querySelector('[data-state-line]')?.textContent;
  const noteOf = (key) => tileOf(key).querySelector('[data-pause-note]')?.dataset.pauseNote;

  it('AC2: its row reads Paused, the limit and when it resumes, with a pause glyph for the live dot and nothing of the limit\'s own error', async () => {
    const s = grid({ workers: [paused('DS-676'), worker('DS-677')], ready: [], next_pass_at: null });
    await screen.findByText('DS-677');
    s.send('backfill', { key: ID, round: 1, log_at: iso(55 * 60e3), events: AT_LIMIT });
    const tile = tileOf('DS-676');
    expect(stateLine('DS-676')).toBe('Paused · 5-hour limit · resumes 16:10');
    expect([tile.hasAttribute('data-paused'), tile.hasAttribute('data-stuck')]).toEqual([true, false]);
    expect(within(tile).getByLabelText('paused').querySelector('svg')).toBeTruthy();
    expect([within(tile).queryByLabelText('running'), within(tile).queryByText(/ago$|No activity/)]).toEqual([null, null]);
    expect(noteOf('DS-676')).toBe('Paused on the 5-hour limit of ben@studia.example. It resumes by itself at 16:10 and picks up where it left off.');
    expect(tile.textContent).not.toMatch(/ended with an error|hit your/);
    expect(within(tile).getByText('opus · high')).toBeTruthy();
    expect(tileOf('DS-677').hasAttribute('data-paused')).toBe(false);
  });

  it('DS-1851 AC1: its row is as tall as a live one, and a pause redraws the signal alone', async () => {
    const s = server();
    let list = [worker('DS-676')];
    s.get.mockImplementation(async () => json({ workers: list, ready: [], next_pass_at: null }));
    const draw = (pausedN) => <Workers path="/workers" go={vi.fn()} snapshot={{ ...SNAP, machine: { ...SNAP.machine, running: 1, paused: pausedN } }} get={s.get} Events={s.Events} />;
    const { rerender } = render(draw(0));
    const live = (await screen.findByText(/ ago$/)).closest('td');
    const row = screen.getByText('DS-676').closest('tr');
    const mark = (name) => within(tileOf('DS-676')).getByLabelText(name).className.split(' ').filter((c) => /^(w|shrink)-/.test(c));
    const wide = mark('running');
    list = [paused('DS-676')];
    await act(async () => { rerender(draw(1)); });
    await vi.waitFor(() => expect(tileOf('DS-676').hasAttribute('data-paused')).toBe(true));
    expect([live.isConnected, row.isConnected, mark('paused')]).toEqual([false, true, wide]);
    // Each of its two lines is cut to one, as every cell's are, with the whole note in the tooltip.
    const cell = tileOf('DS-676').querySelector('[data-state-line]');
    expect([cell.title, cell.querySelectorAll('.truncate').length]).toEqual([noteOf('DS-676'), 2]);
  });

  it('AC2: a reset on another day shows its weekday, and a limit with no reset time or a window Desk can\'t name says so', async () => {
    grid({ workers: [paused('DS-676', { type: 'seven_day', resets_at: new Date(2026, 10, 29, 21, 0).toISOString() }), paused('DS-677', { type: 'unknown', resets_at: null })], ready: [], next_pass_at: null });
    await screen.findByText('DS-677');
    expect(stateLine('DS-676')).toBe('Paused · 7-day limit · resumes Sun 21:00');
    expect(noteOf('DS-676')).toBe('Paused on the 7-day limit of ben@studia.example. It resumes by itself on Sun 21:00 and picks up where it left off.');
    expect(stateLine('DS-677')).toBe('Paused · usage limit · resumes when the limit lifts');
    expect(noteOf('DS-677')).toBe('Paused on the usage limit of ben@studia.example. It resumes by itself when the limit lifts and picks up where it left off.');
  });

  it('AC2: a reset a week or more away shows its date and still its time', async () => {
    grid({ workers: [paused('DS-676', { type: 'seven_day', resets_at: new Date(2026, 11, 5, 21, 0).toISOString() })], ready: [], next_pass_at: null });
    await screen.findByText('DS-676');
    expect(stateLine('DS-676')).toBe('Paused · 7-day limit · resumes 05 Dec 21:00');
    expect(noteOf('DS-676')).toBe('Paused on the 7-day limit of ben@studia.example. It resumes by itself on 05 Dec 21:00 and picks up where it left off.');
  });

  it('AC3: the header counts paused workers apart from running ones, from the snapshot or, without its figure, from the list', async () => {
    const s = server({ workers: [paused('DS-676'), paused('DS-677'), worker('DS-678')], ready: [], next_pass_at: null });
    const draw = (machine) => <Workers path="/workers" go={vi.fn()} snapshot={{ ...SNAP, machine }} get={s.get} Events={s.Events} />;
    const { rerender } = render(draw({ running: 27, paused: 12, cap: 30, room: 3, avail_gib: 22.2 }));
    await screen.findByText('DS-678');
    const header = () => document.querySelector('[data-header-line]').textContent;
    expect(header()).toBe('15 running · 12 paused · machine cap 30 · 22.2 GiB free');
    await act(async () => { rerender(draw({ running: 3, cap: 30, room: 3, avail_gib: 22.2 })); });
    expect(header()).toBe('1 running · 2 paused · machine cap 30 · 22.2 GiB free');
    await act(async () => { rerender(draw({ running: 27, paused: 0, cap: 30, room: 3, avail_gib: 22.2 })); });
    expect(header()).toBe('27 running · machine cap 30 · 22.2 GiB free');
  });

  it('DS-1851 AC1: the header keeps its figures on one line, whole in the tooltip, and the read stamp holds no room from them while empty', async () => {
    grid({ workers: [paused('DS-676')], ready: [], next_pass_at: null });
    await screen.findByText('DS-676');
    const line = document.querySelector('[data-header-line]');
    // jsdom does no layout, so the rules are read as written: the line starts at the title and is cut, never wrapped.
    expect(line.previousElementSibling.tagName).toBe('H1');
    expect(line.className.split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'flex-1', 'truncate']));
    expect(line.title).toBe(line.textContent);
    expect(line.nextElementSibling.className).toBe('desk-resource-stamp w-auto! max-w-none!');
    expect(line.nextElementSibling.textContent).toBe('');
  });

  it('AC4: Stop… and Open work on a paused card as they do on a live one', async () => {
    const { go } = grid({ workers: [paused('DS-676')], ready: [], next_pass_at: null });
    const tile = await screen.findByText('DS-676').then((el) => el.closest('[data-worker]'));
    fireEvent.click(within(tile).getByRole('button', { name: 'Stop…' }));
    expect(within(tile).getByRole('group', { name: 'Stop DS-676' })).toBeTruthy();
    expect(within(tile).getByRole('button', { name: 'Stop and hold' })).toBeTruthy();
    fireEvent.click(within(tile).getByRole('button', { name: 'DS-676' }));
    expect(go).toHaveBeenCalledWith('/workers/desk-skills/DS-676');
  });

  it('AC5: once the pass resumes it, the next read draws the card live again with no reload, and the limit\'s rows stay out', async () => {
    const s = server();
    let list = [paused('DS-676')];
    s.get.mockImplementation(async (url) => (url === '/api/workers' ? json({ workers: list, ready: [], next_pass_at: null }) : json({}, 404)));
    const draw = (pausedN) => <Workers path="/workers" go={vi.fn()} snapshot={{ ...SNAP, machine: { ...SNAP.machine, running: 1, paused: pausedN } }} get={s.get} Events={s.Events} />;
    const { rerender } = render(draw(1));
    await screen.findByText('DS-676');
    s.send('backfill', { key: ID, round: 1, log_at: iso(55 * 60e3), events: AT_LIMIT });
    expect(stateLine('DS-676')).toBe('Paused · 5-hour limit · resumes 16:10');
    // The limit lifts: the pass clears the pause, the snapshot's paused count moves, and the worker writes again.
    list = [worker('DS-676', { log_at: iso(3000) })];
    await act(async () => { rerender(draw(0)); });
    await vi.waitFor(() => expect(tileOf('DS-676').hasAttribute('data-paused')).toBe(false));
    s.send('worker', { key: ID, ...said('Picking up at Verify: running the workers tests again.', 3000) });
    const tile = tileOf('DS-676');
    expect(within(tile).getByLabelText('running')).toBeTruthy();
    expect(within(tile).getByText('3 s ago')).toBeTruthy();
    expect(document.querySelector('[data-header-line]').textContent).toBe('1 running · machine cap 30 · 27.5 GiB free');
    expect(tile.textContent).not.toMatch(/ended with an error|hit your/);
    expect(tile.querySelector('[data-pause-note]')).toBeNull();
  });

  it.each([
    ['a limit with a reset time', FIVE], ['a limit with none', { type: 'unknown', resets_at: null }],
  ])('DS-1881 AC1: %s reads the same stage, reason and next step in the list and in the worker\'s detail', async (_, limit) => {
    const s = server({ workers: [paused('DS-676', limit)], ready: [], next_pass_at: null });
    const view = (path) => <Workers path={path} go={vi.fn()} snapshot={SNAP} get={s.get} Events={s.Events} />;
    // The log is a stage ahead of the list, as it is between two reads of the list.
    const log = { key: ID, round: 1, log_at: iso(55 * 60e3), events: [{ kind: 'stage', label: '4/9 verify', at: iso(60 * 60e3) }, ...AT_LIMIT] };
    const { rerender } = render(view('/workers'));
    await screen.findByText('DS-676');
    s.send('backfill', log);
    const said = [tileOf('DS-676').querySelector('[data-stage]').textContent, stateLine('DS-676'), noteOf('DS-676')];
    rerender(view('/workers/desk-skills/DS-676'));
    await logPending();
    s.send('backfill', log);
    const stage = document.querySelector('[data-stage-title]').textContent.split(' · ')[0];
    expect([stage, document.querySelector('[data-verdict]').textContent, document.querySelector('[data-hero]').textContent]).toEqual(said);
    expect(said[0]).toBe('4/9 Verify');
    expect(document.querySelector('[data-worker-state]').textContent).toBe('Paused');
  });

  it('DS-1881: the detail leads back to its repo\'s workers and on to Health', async () => {
    const s = server({ workers: [paused('DS-676')], ready: [], next_pass_at: null });
    const go = vi.fn();
    render(<Workers path="/workers/desk-skills/DS-676" go={go} snapshot={SNAP} routes={{ health: () => null }} get={s.get} Events={s.Events} />);
    await logPending();
    fireEvent.click(screen.getByRole('button', { name: '← desk-skills workers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check health →' }));
    expect(go.mock.calls).toEqual([['/workers/desk-skills'], ['/health']]);
  });

  it('DS-1881: the detail lists its start and each stage it reported, a missing time labelled, and its key opens its ticket', async () => {
    const s = server({ workers: [worker('DS-676', { stage: { label: '3/9 implement', at: null } })], ready: [], next_pass_at: null });
    const go = vi.fn();
    render(<Workers path="/workers/desk-skills/DS-676" go={go} snapshot={SNAP} routes={{ ticket: () => null }} get={s.get} Events={s.Events} />);
    await logPending();
    const events = () => [...document.querySelectorAll('[data-event]')].map((r) => [...r.children].map((c) => c.textContent));
    const spawned = ['07:48', 'Spawned', 'port 4831 · ben@studia.example'];
    await waitFor(() => expect(events()).toEqual([spawned, ['Not reported', '3/9 Implement', 'Start not reported']]));
    s.send('backfill', { key: ID, round: 1, log_at: iso(4000), events: [{ kind: 'stage', label: '3/9 implement', at: at(8, 0) }, { kind: 'stage', label: '4/9 verify', at: at(9, 30) }] });
    expect(events()).toEqual([spawned, ['08:00', '3/9 Implement', '1h 30m in stage'], ['09:30', '4/9 Verify', '32m so far']]);
    fireEvent.click(screen.getByRole('button', { name: 'DS-676' }));
    expect(go).toHaveBeenCalledWith('/t/desk-skills/DS-676');
  });

  it('its live view says it is paused and when it resumes, not that it is running or stuck', async () => {
    const s = focused({ workers: [paused('DS-676')], ready: [], next_pass_at: null });
    await logPending();
    s.send('backfill', { key: ID, round: 1, log_at: iso(55 * 60e3), events: AT_LIMIT });
    expect(document.querySelector('[data-verdict]').textContent).toBe('Paused · 5-hour limit · resumes 16:10');
    expect(document.querySelector('[data-hero]').textContent).toBe('Paused on the 5-hour limit of ben@studia.example. It resumes by itself at 16:10 and picks up where it left off.');
    expect(screen.queryByText('Running')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop worker…' })).toBeTruthy();
  });
});

describe('stopping a worker', () => {
  const stopped = (res) => {
    const s = focused();
    s.get.mockImplementation(async (url, o) => (url.endsWith('/stop') && o?.method === 'POST' ? json(res, res.exit === 0 ? 200 : res.exit === 11 ? 409 : 500)
      : url === '/api/workers' ? json({ workers: [worker('DS-676')], ready: [], next_pass_at: null }) : json({}, 404)));
    return s;
  };

  it('AC1: Stop worker… opens an inline confirm on Keep running; Stop and hold posts the stop and shows its output as written', async () => {
    const out = 'DS-676 stopped: its worker (pid 48213) ended; committed as 3f9a2c1d8e04 on feat/DS-676-x; DS-676 is held, and starts again only once you let it (needs-you: start)';
    const s = stopped({ exit: 0, stdout: `${out}\n`, stderr: '', before: { state: 'running', held: false, stage: '4/9 verify' }, after: { state: 'parked', held: true, stage: '4/9 verify', at: at(10, 14) } });
    await logPending();
    await screen.findByText('Running');
    fireEvent.click(screen.getByRole('button', { name: 'Stop worker…' }));
    const confirm = screen.getByRole('group', { name: 'Stop DS-676' });
    expect(within(confirm).getByText('Stop DS-676 and hold it?')).toBeTruthy();
    expect(document.activeElement.textContent).toBe('Keep running');
    expect(confirm.textContent).toContain('Runs: queue.mjs stop DS-676');
    expect(s.get.mock.calls.some(([u]) => u.endsWith('/stop'))).toBe(false);
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Stop and hold' })); });
    const posts = s.get.mock.calls.filter(([u]) => u.endsWith('/stop'));
    expect(posts.map(([u, o]) => [u, o.method, o.body])).toEqual([[`/api/repos/${SLUG}/tickets/DS-676/stop`, 'POST', '{}']]);
    expect((await screen.findByText(out)).tagName).toBe('PRE');
    expect(screen.getByText('Stopped at 10:14. DS-676 is held.')).toBeTruthy();
    expect(screen.getByText("It's in Needs you. Answer it with start to resume.")).toBeTruthy();
  });

  it('AC2: the live view\'s state line shows it held once the stop exits 0', async () => {
    stopped({ exit: 0, stdout: 'x\n', stderr: '', before: { state: 'running', held: false, stage: '4/9 verify' }, after: { state: 'parked', held: true, stage: '4/9 verify', at: at(10, 14) } });
    await screen.findByText('Running');
    fireEvent.click(screen.getByRole('button', { name: 'Stop worker…' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop and hold' })); });
    expect((await screen.findByText(/◆ held/)).closest('[data-state-line]').textContent).toBe('◆ held held by you at 10:14 · 4/9 Verify');
    expect(screen.queryByText('Running')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop worker…' })).toBeNull();
  });

  it('AC3: a stop that exits 11 with its state unchanged shows the refusal as written beside the button, and nothing reads as stopped', async () => {
    const refusal = "queue: DS-676's worker has already printed AUTOPILOT_DONE, so the next pass records it done and stops its session: nothing was changed";
    stopped({ exit: 11, stdout: '', stderr: `${refusal}\n`, before: { state: 'running', held: false, stage: '4/9 verify' }, after: { state: 'running', held: false, stage: '4/9 verify', at: null } });
    await screen.findByText('Running');
    fireEvent.click(screen.getByRole('button', { name: 'Stop worker…' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop and hold' })); });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('queue.mjs stop refused (exit 11)')).toBeTruthy();
    expect(alert.querySelector('[data-stop-out]').textContent).toBe(refusal);
    expect(within(alert).getByText('Nothing was changed. The Workers list is current.')).toBeTruthy();
    expect(alert.closest('section[aria-label="Actions"]').querySelector('button').textContent).toBe('Stop worker…');
    expect(screen.queryByText(/held/)).toBeNull();
    expect(screen.queryByText(/^Stopped/)).toBeNull();
    expect(screen.getByText('Running')).toBeTruthy();
  });

  it('Esc and Keep running close the confirm and post nothing', async () => {
    const s = stopped({ exit: 0 });
    await screen.findByText('Running');
    fireEvent.click(screen.getByRole('button', { name: 'Stop worker…' }));
    fireEvent.keyDown(screen.getByRole('group', { name: 'Stop DS-676' }), { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Stop DS-676' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop worker…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep running' }));
    expect(screen.queryByRole('group', { name: 'Stop DS-676' })).toBeNull();
    expect(s.get.mock.calls.some(([u]) => u.endsWith('/stop'))).toBe(false);
  });

  it('the result is picked by exit code and state, never by the output\'s wording', () => {
    const running = { state: 'running', held: false, stage: '4/9 verify', at: null };
    const heldAt = { state: 'parked', held: true, stage: '4/9 verify', at: at(10, 14) };
    expect(stopOutcome('DS-676', { exit: 11, stdout: 'DS-676 stopped: … not committed: boom', stderr: '', before: running, after: heldAt })).toMatchObject({ title: "DS-676's worker has ended, but not cleanly", state: '◆ held', note: 'Any uncommitted work is still in its worktree.', held: true });
    expect(stopOutcome('DS-676', { exit: 11, stdout: 'DS-676 stopped', stderr: '', before: running, after: running })).toMatchObject({ title: 'queue.mjs stop refused (exit 11)', held: false });
    // A pass that finished it while the stop waited: refused, nothing ended, so nothing says it ended.
    expect(stopOutcome('DS-676', { exit: 11, stdout: '', stderr: 'queue: DS-676 has no running worker (it is done): nothing was changed\n', before: running, after: { state: 'done', held: false, stage: '7/9 pr', at: null } }))
      .toMatchObject({ title: 'DS-676 changed while the stop ran', state: 'now done', note: 'Its worker may have ended already. If it did, any uncommitted work is still in its worktree.', held: false });
    expect(stopOutcome('DS-676', { exit: 2, stdout: '', stderr: 'queue: no such ticket in the queue: DS-676. Nothing was changed\n', before: running, after: { state: null, held: false } }))
      .toMatchObject({ title: 'DS-676 is no longer in the queue', out: 'queue: no such ticket in the queue: DS-676. Nothing was changed', note: 'It may have finished. The Workers list is current.' });
    expect(stopOutcome('DS-676', { error: { code: 'running', message: 'DS-676 is not running in desk-skills, so nothing was stopped.' } })).toMatchObject({ title: 'DS-676 is not running in desk-skills, so nothing was stopped.', held: false });
    expect(stopOutcome('DS-676', null).held).toBe(false);
  });
});

describe('a worker\'s live view', () => {
  const backfill = (s, events, more = {}) => s.send('backfill', { key: ID, round: 1, log_at: iso(4000), events, ...more });

  it('DS-1974 AC1: unread, the view holds the room of its line, its log and its facts, and what its reads would move is drawn afresh', async () => {
    client.clear();
    let answer;
    const s = server();
    const get = vi.fn((url) => (url === '/api/workers' ? new Promise((ok) => { answer = ok; }) : s.get(url)));
    render(<Workers path="/workers/desk-skills/DS-676" go={vi.fn()} snapshot={SNAP} routes={{ conversations: () => null }} get={get} Events={s.Events} />);
    await logPending();
    const room = document.querySelector('[data-hero-room]'), box = document.querySelector('[data-stream]');
    const facts = () => [...document.querySelectorAll('dt')].map((d) => d.textContent);
    const names = facts(), height = box.style.height, sized = room.className;
    expect([room.textContent, sized, height, names.length]).toEqual(['', 'h-9', '50vh', 7]);
    // The log first: a line, a stage done and the events, none of them the element that stood there before.
    const done = document.querySelector('[data-stage="0"] span');
    backfill(s, [{ kind: 'spawn', at: iso(20 * 60e3) }, { kind: 'stage', label: '3/9 implement', at: iso(15 * 60e3) }, { kind: 'text', text: 'Reading the ticket', at: iso(1000) }]);
    expect(document.querySelector('[data-hero-room]')).toBe(room);
    expect([room.className, box.style.height, done.isConnected]).toEqual([sized, height, false]);
    const line = room.querySelector('[data-hero]');
    expect([line.title, line.className.includes('truncate')]).toEqual(['Implementing: Reading the ticket', true]);
    const button = screen.getByRole('button', { name: 'Open conversation about this worker' }), row = document.querySelector('[data-event="3"]'), spawned = screen.getByText(/^Spawned \d/);
    expect(document.querySelector('[data-held-stop]').textContent).toBe('Stop worker…');
    // Then the list: Stop in the room held for it, a row above the stage's and a longer divider.
    await act(async () => { answer(json({ workers: [worker('DS-676')], ready: [], next_pass_at: null })); });
    expect(screen.getByRole('button', { name: 'Stop worker…' })).toBeTruthy();
    expect(document.querySelector('[data-held-stop]')).toBeNull();
    expect([button, row, spawned].map((el) => el.isConnected)).toEqual([true, false, false]);
    expect(facts()).toEqual(names);
  });

  it('DS-1974 AC1: a list read with no such worker has no Stop, so the button beside its room is drawn afresh, focus kept', async () => {
    client.clear();
    let answer;
    const s = server();
    const get = vi.fn((url) => (url === '/api/workers' ? new Promise((ok) => { answer = ok; }) : s.get(url)));
    render(<Workers path="/workers/desk-skills/DS-676" go={vi.fn()} snapshot={SNAP} routes={{ conversations: () => null }} get={get} Events={s.Events} />);
    const talk = () => screen.getByRole('button', { name: 'Open conversation about this worker' });
    const was = talk();
    act(() => was.focus());
    await act(async () => { answer(json({ workers: [], ready: [], next_pass_at: null })); });
    expect([was.isConnected, document.querySelector('[data-held-stop]')]).toEqual([false, null]);
    expect(document.activeElement).toBe(talk());
  });

  it.each([['running', [worker('issue-12')]], ['not running', []]])('DS-1974 AC1: a ticket with no tracker key, %s, has one row of one height before and after the list', async (_name, workers) => {
    client.clear();
    let answer;
    const s = server();
    const get = vi.fn((url) => (url === '/api/workers' ? new Promise((ok) => { answer = ok; }) : s.get(url)));
    render(<Workers path="/workers/desk-skills/issue-12" go={vi.fn()} snapshot={SNAP} routes={{ conversations: () => null }} get={get} Events={s.Events} />);
    const head = document.querySelector('[data-worker-head]');
    expect(screen.queryByRole('button', { name: 'Open conversation about this worker' })).toBeNull();
    await act(async () => { answer(json({ workers, ready: [], next_pass_at: null })); });
    expect(document.querySelector('[data-worker-head]')).toBe(head);
    // jsdom does no layout, so the rules are read as written: the row is as tall as Stop, and the panel under Stop, empty, takes no gap.
    expect(head.className.split(' ')).toContain('min-h-7');
    const stop = screen.queryByRole('button', { name: 'Stop worker…' }), panel = document.querySelector('[data-stop-panel]');
    expect(!!stop).toBe(workers.length > 0);
    if (stop) expect([stop.className.split(' ').includes('h-7'), panel.childNodes.length, panel.className.includes('empty:hidden')]).toEqual([true, 0, true]);
  });

  it("DS-1974: a call's result, wider than its \"running\", is drawn afresh with the counts beside it", async () => {
    const s = focused();
    await logPending();
    backfill(s, []);
    s.send('worker', { key: ID, ...tool('t1', 'Edit', 'a.mjs', 1000), added: 4, removed: 2 });
    const was = ['+4', '−2', 'running'].map((t) => within(document.querySelector('[data-tool="Edit"]')).getByText(t));
    s.send('worker', { key: ID, kind: 'output', id: 't1', offset: 812, round: 1, bytes: 90, lines: 2, error: false, at: iso(500) });
    expect(document.querySelector('[data-tool="Edit"]').textContent).toBe('Edita.mjs+4−2✓ 2 lines');
    expect(was.map((el) => el.isConnected)).toEqual([false, false, false]);
  });

  it('AC4: a tool call the worker writes shows as a card naming the tool and its input', async () => {
    const s = focused();
    await logPending();
    expect(s.streams[0].url).toBe(`/api/events?watch=${encodeURIComponent(ID)}`);
    backfill(s, [{ kind: 'stage', label: '3/9 implement', at: iso(15 * 60e3) }]);
    s.send('worker', { key: ID, ...tool('t1', 'Bash', 'bash tests/run.sh test_desk_ui_worker.mjs', 1000) });
    const card = document.querySelector('[data-tool="Bash"]');
    expect(card.textContent).toContain('Bashbash tests/run.sh test_desk_ui_worker.mjs');
    expect(document.querySelector('[data-hero]').textContent).toMatch(/^Implementing: running bash tests\/run\.sh test_desk_ui_worker\.mjs/);
  });

  it('AC5: a tool result\'s body is read from the server only when its card is opened', async () => {
    const s = focused(undefined, { [`/api/repos/${SLUG}/tickets/DS-676/log`]: { results: [{ id: 't1', text: 'PASS 1\nPASS 2', lines: 2, truncated: false, error: false }] } });
    await logPending();
    backfill(s, [tool('t1', 'Bash', 'bash tests/run.sh'), { kind: 'output', id: 't1', offset: 812, round: 1, bytes: 90, lines: 2, error: false, at: iso(50e3) }]);
    const logReads = () => s.get.mock.calls.filter(([u]) => u.includes('/log?'));
    expect(logReads()).toHaveLength(0);
    expect(screen.queryByText(/PASS 1/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /bash tests\/run\.sh/ })); });
    expect(logReads().map(([u]) => u)).toEqual([`/api/repos/${SLUG}/tickets/DS-676/log?at=812&round=1`]);
    expect((await screen.findByText(/PASS 1/)).textContent).toBe('PASS 1\nPASS 2');
  });

  it('AC6: tool calls the server merged show as one line', async () => {
    const s = focused();
    await logPending();
    backfill(s, []);
    s.send('worker', { key: ID, kind: 'tools', n: 80, names: ['Grep', 'Read'], at: iso(1000) });
    expect(document.querySelector('[data-tools]').textContent).toBe('▸ +80 tool calls (Grep, Read)');
  });

  it('AC8: scrolling up turns Follow off, and new events show Jump to latest with their count', async () => {
    const s = focused();
    await logPending();
    backfill(s, [tool('t0', 'Read', '/w/a.mjs')]);
    const box = document.querySelector('[data-stream]');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 2000 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 400 });
    box.scrollTop = 200;
    fireEvent.scroll(box);
    expect(screen.getByRole('button', { name: /Follow/ }).getAttribute('aria-pressed')).toBe('false');
    for (let i = 1; i <= 12; i += 1) s.send('worker', { key: ID, ...tool(`n${i}`, 'Grep', `p${i}`, 1000) });
    const jump = screen.getByRole('button', { name: /Jump to latest/ });
    expect(jump.textContent).toBe('Jump to latest ↓ (12 new)');
    fireEvent.click(jump);
    expect(screen.getByRole('button', { name: /Follow/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
  });

  it('AC8: turning Follow off with its button counts only the events that arrive after', async () => {
    const s = focused();
    await logPending();
    backfill(s, [tool('t0', 'Read', '/w/a.mjs'), tool('t1', 'Read', '/w/b.mjs')]);
    fireEvent.click(screen.getByRole('button', { name: /Follow/ }));
    expect(screen.getByRole('button', { name: /Follow/ }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
    for (let i = 1; i <= 3; i += 1) s.send('worker', { key: ID, ...tool(`n${i}`, 'Grep', `p${i}`, 1000) });
    s.send('worker', { key: ID, kind: 'output', id: 'n3', offset: 9, round: 1, lines: 1, error: false, at: iso(500) });
    expect(screen.getByRole('button', { name: /Jump to latest/ }).textContent).toBe('Jump to latest ↓ (3 new)');
  });

  it('AC8: the new count keeps growing once the window keeps only its last 2000 events', async () => {
    const s = focused();
    await logPending();
    backfill(s, Array.from({ length: 2000 }, (_, i) => said(`q${i}`)));
    fireEvent.click(screen.getByRole('button', { name: /Follow/ }));
    for (let i = 1; i <= 12; i += 1) s.send('worker', { key: ID, ...tool(`n${i}`, 'Grep', `p${i}`, 1000) });
    expect(screen.getByRole('button', { name: /Jump to latest/ }).textContent).toBe('Jump to latest ↓ (12 new)');
  });

  it('AC9: a backfill holding a rotation files the round before it as round 1, which Show round 1 shows', async () => {
    const s = focused({ workers: [worker('DS-676', { fix_try: 1 })], ready: [], next_pass_at: null });
    await logPending();
    backfill(s, [tool('t0', 'Read', '/w/round-one.mjs'), { kind: 'rotated', round: 2, at: at(11, 20) }, tool('t1', 'Read', '/w/round-two.mjs')], { round: 2 });
    const divider = [...document.querySelectorAll('[data-marker]')].find((d) => d.textContent.startsWith('Round 2'));
    expect(divider.textContent).toBe('Round 2 · fix try 1 started 11:20 · Show round 1');
    expect(screen.queryByText('/w/round-one.mjs')).toBeNull();
    fireEvent.click(within(divider).getByRole('button', { name: 'Show round 1' }));
    expect(screen.getByText('/w/round-one.mjs')).toBeTruthy();
    expect(s.get.mock.calls.filter(([u]) => u.includes('/rounds/'))).toHaveLength(0);
  });

  it('AC9: a window opening on round 2 shows its divider, and Show round 1 reads round 1 from the server', async () => {
    const s = focused({ workers: [worker('DS-676', { fix_try: 1 })], ready: [], next_pass_at: null },
      { [`/api/repos/${SLUG}/tickets/DS-676/rounds/1`]: { round: 1, events: [tool('t0', 'Read', '/w/round-one.mjs')] } });
    await logPending();
    backfill(s, [{ kind: 'rotated', round: 2, at: at(11, 20) }, tool('t1', 'Read', '/w/round-two.mjs')], { round: 2 });
    const divider = [...document.querySelectorAll('[data-marker]')].find((d) => d.textContent.startsWith('Round 2'));
    expect(divider.textContent).toBe('Round 2 · fix try 1 started 11:20 · Show round 1');
    await act(async () => { fireEvent.click(within(divider).getByRole('button', { name: 'Show round 1' })); });
    expect(s.get.mock.calls.map(([u]) => u).filter((u) => u.includes('/rounds/'))).toEqual([`/api/repos/${SLUG}/tickets/DS-676/rounds/1`]);
    expect(await screen.findByText('/w/round-one.mjs')).toBeTruthy();
  });

  it('AC9: opening another worker shows none of the last one\'s earlier rounds, and reads its own from the server', async () => {
    const two = { workers: [worker('DS-676', { fix_try: 1 }), worker('DS-677', { fix_try: 1 })], ready: [], next_pass_at: null };
    const s = server(two, { [`/api/repos/${SLUG}/tickets/DS-676/rounds/1`]: { round: 1, events: [tool('t0', 'Read', '/w/676-round-one.mjs')] },
      [`/api/repos/${SLUG}/tickets/DS-677/rounds/1`]: { round: 1, events: [tool('u0', 'Read', '/w/677-round-one.mjs')] } });
    const view = (key) => <Workers path={`/workers/desk-skills/${key}`} go={vi.fn()} snapshot={SNAP} get={s.get} Events={s.Events} />;
    const divider = () => [...document.querySelectorAll('[data-marker]')].find((d) => d.textContent.startsWith('Round 2'));
    const { rerender } = render(view('DS-676'));
    await logPending();
    backfill(s, [{ kind: 'rotated', round: 2, at: at(11, 20) }, tool('t1', 'Read', '/w/676-round-two.mjs')], { round: 2 });
    await act(async () => { fireEvent.click(within(divider()).getByRole('button', { name: 'Show round 1' })); });
    expect(await screen.findByText('/w/676-round-one.mjs')).toBeTruthy();
    rerender(view('DS-677'));
    await logPending();
    s.send('backfill', { key: `${SLUG}/DS-677`, round: 2, log_at: iso(4000), events: [{ kind: 'rotated', round: 2, at: at(11, 20) }, tool('u1', 'Read', '/w/677-round-two.mjs')] });
    expect(screen.queryByText('/w/676-round-one.mjs')).toBeNull();
    await act(async () => { fireEvent.click(within(divider()).getByRole('button', { name: 'Show round 1' })); });
    expect(await screen.findByText('/w/677-round-one.mjs')).toBeTruthy();
    expect(screen.queryByText('/w/676-round-one.mjs')).toBeNull();
  });

  it('AC9: a log rotated to a new round shows the round\'s divider, and Show round 1 shows the round before', async () => {
    const s = focused({ workers: [worker('DS-676', { fix_try: 1 })], ready: [], next_pass_at: null });
    await logPending();
    backfill(s, [tool('t0', 'Read', '/w/round-one.mjs')]);
    s.send('worker', { key: ID, kind: 'rotated', round: 2, at: at(11, 20) });
    await screen.findByText(/fix try 1/);
    const divider = [...document.querySelectorAll('[data-marker]')].find((d) => d.textContent.startsWith('Round 2'));
    expect(divider.textContent).toBe('Round 2 · fix try 1 started 11:20 · Show round 1');
    expect(screen.queryByText('/w/round-one.mjs')).toBeNull();
    fireEvent.click(within(divider).getByRole('button', { name: 'Show round 1' }));
    expect(screen.getByText('/w/round-one.mjs')).toBeTruthy();
    expect(within(divider).getByRole('button', { name: 'Hide round 1' })).toBeTruthy();
  });

  it('AC9: Show round 1 stays once the round\'s divider is past the last 2000 events kept', async () => {
    const s = focused({ workers: [worker('DS-676', { fix_try: 1 })], ready: [], next_pass_at: null });
    await logPending();
    backfill(s, [tool('t0', 'Read', '/w/round-one.mjs')]);
    s.send('worker', { key: ID, kind: 'rotated', round: 2, at: at(11, 20) });
    s.sendAll('worker', Array.from({ length: 2001 }, (_, i) => ({ key: ID, ...said(`p${i}`, 1000) })));
    const divider = [...document.querySelectorAll('[data-marker]')].find((d) => d.textContent.startsWith('Round 2'));
    expect(divider.textContent).toBe('Round 2 · fix try 1 started 11:20 · Show round 1');
    fireEvent.click(within(divider).getByRole('button', { name: 'Show round 1' }));
    expect(screen.getByText('/w/round-one.mjs')).toBeTruthy();
  });

  it('AC9: a round shown from memory that a reconnect\'s backfill drops is read from the server', async () => {
    const s = focused({ workers: [worker('DS-676', { fix_try: 1 })], ready: [], next_pass_at: null },
      { [`/api/repos/${SLUG}/tickets/DS-676/rounds/1`]: { round: 1, events: [tool('t9', 'Read', '/w/round-one-kept.mjs')] } });
    await logPending();
    backfill(s, [tool('t0', 'Read', '/w/round-one.mjs'), { kind: 'rotated', round: 2, at: at(11, 20) }], { round: 2 });
    const divider = () => [...document.querySelectorAll('[data-marker]')].find((d) => d.textContent.startsWith('Round 2'));
    fireEvent.click(within(divider()).getByRole('button', { name: 'Show round 1' }));
    expect(screen.getByText('/w/round-one.mjs')).toBeTruthy();
    await act(async () => { backfill(s, [{ kind: 'rotated', round: 2, at: at(11, 20) }], { round: 2 }); });
    expect(s.get.mock.calls.map(([u]) => u).filter((u) => u.includes('/rounds/'))).toEqual([`/api/repos/${SLUG}/tickets/DS-676/rounds/1`]);
    expect(await screen.findByText('/w/round-one-kept.mjs')).toBeTruthy();
    expect(document.querySelector('[data-round-pending="1"]')).toBeNull();
  });

  it('AC11: a log the server cannot read says so and gives the command to tail it', async () => {
    const s = focused();
    await logPending();
    backfill(s, [{ kind: 'error', file: 'DS-676.log', code: 'EACCES', reason: 'permission denied', path: `~/.desk-autopilot/${SLUG}/logs/DS-676.log` }]);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/^Can't read/).textContent).toBe("Can't read DS-676.log (permission denied). Open it in Terminal:");
    expect(alert.querySelector('code').textContent).toBe(`tail -f ~/.desk-autopilot/${SLUG}/logs/DS-676.log`);
  });

  it('a worker with no log yet says it is in preflight', async () => {
    const s = focused();
    await logPending();
    backfill(s, [{ kind: 'waiting' }], { log_at: null });
    expect(screen.getByText(NO_LOG_YET)).toBeTruthy();
  });

  it('DS-743 AC4: the live view offers Stop worker… and no longer says Desk has no stop button', async () => {
    focused();
    await screen.findByText('Running');
    expect(screen.getByRole('button', { name: 'Stop worker…' })).toBeTruthy();
    expect(screen.queryByText(NO_STOP)).toBeNull();
  });
});

describe('the ticket page\'s Live tab', () => {
  it('AC12: DS-676\'s Live tab shows the same stream', async () => {
    const ticket = { key: 'DS-676', repo: 'desk-skills', state: 'running', group: 'running', title: 'DS-676 title', stage: { label: '3/9 implement', at: iso(15 * 60e3) },
      passes: { live: true }, behind: [], collides: [], blocks: [], files: [], schedule: [], worker: null, pr: null };
    const s = server(undefined, { [`/api/repos/${SLUG}/tickets/DS-676`]: ticket });
    render(<TicketPage path="/t/desk-skills/DS-676/live" go={vi.fn()} snapshot={SNAP} get={s.get} Events={s.Events} />);
    await screen.findByRole('heading', { name: 'DS-676 title' }).catch(() => screen.findAllByText('DS-676 title'));
    expect(screen.getByRole('button', { name: 'Live' }).getAttribute('aria-current') ?? screen.getByRole('button', { name: 'Live' }).getAttribute('aria-selected')).toBeTruthy();
    expect(s.streams.map((e) => e.url)).toEqual([`/api/events?watch=${encodeURIComponent(ID)}`]);
    s.send('backfill', { key: ID, round: 1, log_at: iso(4000), events: [tool('t1', 'Edit', 'skills/desk-pr/scripts/stitch.mjs')] });
    expect(document.querySelector('[data-tool="Edit"]').textContent).toContain('skills/desk-pr/scripts/stitch.mjs');
    expect(screen.queryByText(NO_STOP)).toBeNull();
  });

  it('AC12: the same key\'s Live tab in another repo shows none of the first repo\'s earlier rounds', async () => {
    const OTHER = 'acme__other';
    const snap = { ...SNAP, repos: [...SNAP.repos, { ...SNAP.repos[0], id: OTHER, slug: OTHER, name: 'other' }] };
    const ticket = (repo) => ({ key: 'DS-676', repo, state: 'running', group: 'running', title: `${repo} DS-676`, stage: { label: '3/9 implement', at: iso(15 * 60e3) },
      passes: { live: true }, behind: [], collides: [], blocks: [], files: [], schedule: [], worker: null, pr: null });
    const s = server({ workers: [worker('DS-676', { fix_try: 1 }), worker('DS-676', { slug: OTHER, repo: 'other', fix_try: 1 })], ready: [], next_pass_at: null }, {
      [`/api/repos/${SLUG}/tickets/DS-676/rounds/1`]: { round: 1, events: [tool('t0', 'Read', '/w/skills-round-one.mjs')] },
      [`/api/repos/${OTHER}/tickets/DS-676/rounds/1`]: { round: 1, events: [tool('u0', 'Read', '/w/other-round-one.mjs')] },
      [`/api/repos/${SLUG}/tickets/DS-676`]: ticket('desk-skills'),
      [`/api/repos/${OTHER}/tickets/DS-676`]: ticket('other') });
    const view = (repo) => <TicketPage path={`/t/${repo}/DS-676/live`} go={vi.fn()} snapshot={snap} get={s.get} Events={s.Events} />;
    const divider = () => [...document.querySelectorAll('[data-marker]')].find((d) => d.textContent.startsWith('Round 2'));
    const { rerender } = render(view('desk-skills'));
    await logPending();
    s.send('backfill', { key: ID, round: 2, log_at: iso(4000), events: [{ kind: 'rotated', round: 2, at: at(11, 20) }, tool('t1', 'Read', '/w/skills-round-two.mjs')] });
    await act(async () => { fireEvent.click(within(divider()).getByRole('button', { name: 'Show round 1' })); });
    expect(await screen.findByText('/w/skills-round-one.mjs')).toBeTruthy();
    rerender(view('other'));
    await logPending();
    s.send('backfill', { key: `${OTHER}/DS-676`, round: 2, log_at: iso(4000), events: [{ kind: 'rotated', round: 2, at: at(11, 20) }, tool('u1', 'Read', '/w/other-round-two.mjs')] });
    expect(screen.getByText('/w/other-round-two.mjs')).toBeTruthy();
    expect(screen.queryByText('/w/skills-round-one.mjs')).toBeNull();
    await act(async () => { fireEvent.click(within(divider()).getByRole('button', { name: 'Show round 1' })); });
    expect(await screen.findByText('/w/other-round-one.mjs')).toBeTruthy();
    expect(screen.queryByText('/w/skills-round-one.mjs')).toBeNull();
  });
});

describe('the sidebar', () => {
  it('AC15: lists Workers ⌘3 with its running count, and ⌘3 opens it from any screen', async () => {
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    window.innerWidth = 1440;
    expect(SCREENS.find((x) => x.id === 'workers')).toMatchObject({ key: '3', path: '/workers', label: 'Workers' });
    expect(ROUTES.workers).toBe(Workers);
    const s = server();
    render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: ROUTES }} />);
    await screen.findByText(/^As of /);
    const nav = screen.getByRole('navigation', { name: 'Desk' });
    const item = within(nav).getByTitle('Workers ⌘3');
    expect(item.querySelector('[data-badge="workers"]').textContent).toBe('7');
    act(() => { fireEvent.keyDown(window, { key: '3', metaKey: true }); });
    expect(await screen.findByRole('heading', { name: 'Workers' })).toBeTruthy();
    expect(await screen.findByText('DS-682')).toBeTruthy();
  });
});

describe('Open conversation about this worker (DS-1044)', () => {
  const mount = (routes) => {
    const s = server({ workers: [worker('DS-676')], ready: [], next_pass_at: null });
    render(<Workers path="/workers/desk-skills/DS-676" go={vi.fn()} snapshot={SNAP} routes={routes} get={s.get} Events={s.Events} />);
    return s;
  };

  it('AC8 in DS-676\'s focused view, Open conversation about this worker opens the Start sheet on DS-676 beside it', async () => {
    const s = mount({ conversations: () => null });
    fireEvent.click(await screen.findByRole('button', { name: 'Open conversation about this worker' }));
    const sheet = document.querySelector('[data-start-panel]');
    // The panel reads its terminals (DS-749) before it shows the sheet.
    expect(await within(sheet).findByRole('heading', { name: 'Start a conversation about DS-676' })).toBeTruthy();
    // The sheet sends its request just after it is drawn.
    await waitFor(() => expect(s.get).toHaveBeenCalledWith(`/api/sessions/start?repo=${SLUG}&ticket=DS-676`));
    expect(document.querySelector('[data-stream]')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep reading' }));
    expect(document.querySelector('[data-start-panel]')).toBeNull();
  });

  it('draws no Open conversation about this worker until Conversations exists', async () => {
    mount({});
    await screen.findByRole('button', { name: 'Stop worker…' });
    expect(screen.queryByRole('button', { name: 'Open conversation about this worker' })).toBeNull();
  });
});
