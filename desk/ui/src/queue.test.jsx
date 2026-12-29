import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Queue, WAITING_SHOWN } from './queue.jsx';
import { client, mapUrl } from './resources.js';
import { passAgo } from './words.js';
import { json } from './test-server.js';
import { ALPHA, BETA } from './two-queues.fixture.js';
import { mapBody, QUEUE as SHOP, SLUG } from './unblock.fixture.js';

const NOW = Date.now();
const ago = (min) => new Date(NOW - min * 60000).toISOString();

// One of queuePageJson's rows.
const row = (key, group, more = {}) => ({ key, group, state: group, pos: null, need: '', holders: [], behind: [],
  starts: '—', ships: '—', title: `${key} title`, lane: 'A', size: 'M', ...more });
// One of its rows for a counted item that is not a ticket row.
const item = (key, kind, group, more = {}) => ({ ...row(key, group, { state: group === 'follow' ? 'follow' : 'needs', title: null, lane: null, size: null }), kind, ...more });
const ROWS = [
  row('DS-700', 'needs', { pos: 12, need: 'answer the park' }),
  row('DS-606', 'running', { pos: 7, need: 'stage 4/9 Verify since 09:53', starts: 'running', ships: 'today 11:51' }),
  row('DS-672', 'running', { pos: 2, need: 'stage 0/9 Triage', starts: 'running', ships: 'today 15:20' }),
  row('DS-563', 'merging', { pos: 13, need: '#651 · approved · green', starts: 'started', pr: 651 }),
  row('DS-615', 'ready', { pos: 6, need: 'waits for DS-606 (shared files)', holders: ['DS-606'], starts: 'today 11:55', ships: 'today 17:34',
    title: 'autopilot: a park waiting on a PR re-reads it before asking again' }),
  row('DS-660', 'ready', { pos: 9, need: 'waits for a free worker', starts: 'today 12:40', ships: 'today 19:02' }),
  row('DS-673', 'waiting', { pos: 3, need: 'behind DS-672 (running, stage 0/9)', behind: ['DS-672'], starts: 'Tue 00:33', ships: 'Tue 08:32' }),
  row('DS-591', 'done'),
  row('DS-590', 'done'),
];
const figures = (rows) => {
  const n = (g) => rows.filter((x) => x.group === g).length;
  return { needs_you: n('needs'), running: n('running'), ready: n('ready'), merging: n('merging'), waiting: n('waiting'), done: n('done'),
    last_pass: '● supervisor · just now', workers: { running: n('running'), allowed: 4, cap: 30, ready_no_place: 1 } };
};
const queue = ({ rows = ROWS, passes = {} } = {}) => ({
  v: 1, id: 'acme__desk-skills', slug: 'acme__desk-skills', name: 'desk-skills', repo: 'desk-skills', jira_browse: null, error: null, figures: figures(rows),
  passes: { live: true, last: ago(0), next: ago(-3), run_by: 'supervisor', supervisor_off: false, ...passes }, rows,
});

async function open(q = queue()) {
  const get = vi.fn(async (url) => (url === '/api/repos/acme__desk-skills' ? json(q) : json({ error: { code: 'repo', message: 'That is not a configured repo or batch.' } }, 404)));
  const go = vi.fn();
  render(<Queue path="/repos/acme__desk-skills" go={go} snapshot={{ at: ago(0), repos: [] }} get={get} />);
  await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
  return { get, go };
}
const groups = () => [...document.querySelectorAll('[data-group]')].map((g) => g.dataset.group);
const rowsIn = (g) => [...document.querySelectorAll(`[data-group="${g}"] [data-row]`)].map((r) => r.dataset.row);
const header = (g) => document.querySelector(`[data-group="${g}"] th`);
const counts = () => Object.fromEntries([...document.querySelectorAll('[data-counts] [data-figure]')].map((f) => [f.dataset.figure, f.querySelector('dd').textContent]));
const keys = () => [...document.querySelectorAll('[data-row]')].map((r) => r.dataset.row);
const press = (key, more = {}) => act(() => { fireEvent.keyDown(window, { key, ...more }); });

afterEach(cleanup);

describe('the Queue list', () => {
  it('AC9 groups the tickets Needs you, Running, Merging, Ready, Waiting and Done, Done collapsed, each row with its position, state, need, starts and ships', async () => {
    await open();
    expect(groups()).toEqual(['needs', 'running', 'merging', 'ready', 'waiting', 'done']);
    expect(rowsIn('running')).toEqual(['DS-606', 'DS-672']);
    expect(rowsIn('ready')).toEqual(['DS-615', 'DS-660']);
    expect(rowsIn('done')).toEqual([]);
    expect(within(header('done')).getByRole('button').getAttribute('aria-expanded')).toBe('false');
    expect(header('done').textContent).toBe('✓Done· 2');
    expect([...document.querySelector('[data-row="DS-660"]').children].map((td) => td.textContent))
      .toEqual(['9', 'DS-660', 'DS-660 title', 'Ready', 'Queued', '–', 'waits for a free worker', 'today 12:40', 'today 19:02']);
    expect([...document.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['#', 'Ticket', 'Work', 'Status', 'Stage', 'Held by', 'Last decision', 'Starts', 'Ships']);
    fireEvent.click(within(header('done')).getByRole('button'));
    expect(rowsIn('done')).toEqual(['DS-591', 'DS-590']);
  });

  it('a needs-you row put off with not now has its own Put off group, which shows only when it has rows', async () => {
    await open(queue({ rows: [...ROWS, row('DS-701', 'putoff', { state: 'putoff' })] }));
    expect(groups()).toEqual(['needs', 'running', 'merging', 'ready', 'waiting', 'putoff', 'done']);
    expect(rowsIn('needs')).toEqual(['DS-700']);
    expect(rowsIn('putoff')).toEqual(['DS-701']);
    // It reads as put off, as desk-q labels it, not as needing you.
    expect(document.querySelector('[data-row="DS-701"] [data-state]').textContent).toBe('Put off');
    expect(header('putoff').textContent).toBe('◇Put off· 1');
  });

  it("AC10 desk-q's longer hold names the files: the row still reads (collides), the files in its hover", async () => {
    const rows = ROWS.map((x) => (x.key === 'DS-615' ? { ...x, need: 'waits for DS-606 (collides on src/f.ts, 1 of 1 place taken)' } : x));
    await open(queue({ rows }));
    const need = document.querySelector('[data-row="DS-615"] [data-need]');
    expect(need.textContent).toBe('waits for DS-606 (collides)');
    expect(within(need).getByText('(collides)').title).toBe("DS-615 and DS-606 change the same files (src/f.ts, 1 of 1 place taken), so they don't run at the same time.");
  });

  it('names a batch whose queue cannot be read', async () => {
    await open({ ...queue(), unreadable: ["Batch bad's queue is unreadable, so its tickets are not counted: Unexpected end of JSON input"] });
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain("▲ Batch bad's queue is unreadable, so its tickets are not counted: Unexpected end of JSON input");
  });

  it("lists desk-q's counted items that are not ticket rows: Needs you's under it, checks for a session in their own group just below", async () => {
    const rows = [...ROWS, item('DS-700', 'step', 'needs', { need: 'add the secret' }), item('sign-in', 'auth', 'needs', { need: 'sign in to GitHub' }),
      item('DS-590', 'follow', 'follow', { need: 'check the prod page' })];
    await open(queue({ rows }));
    expect(groups()).toEqual(['needs', 'follow', 'running', 'merging', 'ready', 'waiting', 'done']);
    // A ticket row and an item about the same ticket are both drawn.
    expect(rowsIn('needs')).toEqual(['DS-700', 'DS-700', 'sign-in']);
    expect(header('follow').textContent).toBe('▹For a session· 1');
    const follow = document.querySelector('[data-group="follow"] [data-row]');
    expect([...follow.children].map((td) => td.textContent)).toEqual(['–', 'DS-590', '', 'Check', '–', '–', 'check the prod page', '—', '—']);
    // An item about no ticket is plain text, not a link.
    const signIn = document.querySelector('[data-row="sign-in"]');
    expect(signIn.dataset.kind).toBe('auth');
    expect(within(signIn).queryByRole('link')).toBeNull();
    expect(signIn.querySelector('[data-state]').textContent).toBe('Needs you');
  });

  it('AC10 DS-615, ready and held by DS-606, reads "waits for DS-606 (collides)", and DS-606 opens its page', async () => {
    const { go } = await open();
    const need = document.querySelector('[data-row="DS-615"] [data-need]');
    expect(need.textContent).toBe('waits for DS-606 (collides)');
    fireEvent.click(within(need).getByRole('link', { name: 'DS-606' }));
    expect(go.mock.calls).toEqual([['/t/desk-skills/DS-606']]);
    // A row and its own key open nothing here (the ticket page from the Queue is DS-1044's).
    go.mockClear();
    fireEvent.click(document.querySelector('[data-row="DS-673"]'));
    fireEvent.click(within(document.querySelector('[data-row="DS-673"]').children[1]).getByText('DS-673'));
    expect(go).not.toHaveBeenCalled();
    // Its blocker is a link too.
    expect(within(document.querySelector('[data-row="DS-673"] [data-need]')).getByRole('link', { name: 'DS-672' })).toBeTruthy();
  });

  it('AC11 with 59 waiting, the Waiting group is collapsed behind "Show all 59 waiting"', async () => {
    const waiting = Array.from({ length: 59 }, (_, i) => row(`DS-${800 + i}`, 'waiting', { pos: 20 + i }));
    await open(queue({ rows: [...ROWS.filter((x) => x.group !== 'waiting'), ...waiting] }));
    expect(WAITING_SHOWN).toBe(20);
    expect(rowsIn('waiting')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 59 waiting' }));
    expect(rowsIn('waiting').length).toBe(59);
  });

  it('AC12 an empty Running group says no worker is on the repo', async () => {
    await open(queue({ rows: ROWS.filter((x) => x.group !== 'running') }));
    expect(header('running').textContent).toBe('●Running· 0No worker on desk-skills right now.');
    expect(header('needs').textContent).toMatch(/· 1$/);
  });

  it('empty Needs you and Ready groups say why', async () => {
    await open(queue({ rows: ROWS.filter((x) => x.group !== 'needs' && x.group !== 'ready') }));
    expect(header('needs').textContent).toBe('◆Needs you· 0Nothing needs you here.');
    expect(header('ready').textContent).toBe('○Ready· 0Nothing ready. Waiting tickets start as their blockers finish.');
  });

  it("AC13 with desk-skills' supervisor off, the body banner says nothing moves", async () => {
    await open(queue({ passes: { live: false, supervisor_off: true, last: ago(120) } }));
    const banner = document.querySelector('[data-banner="supervisor-off"]');
    expect(banner.children[1].textContent).toBe('The supervisor is off for desk-skills, so nothing moves.');
    expect(banner.textContent).toMatch(/Or run \/desk-autopilot in a session\.$/);
    expect(document.querySelector('[data-passes]').textContent).toBe('○ supervisor off · last pass 2h ago');
  });

  it('the header names the repo, counts each group and says who runs the passes', async () => {
    const { go } = await open();
    // Held is the ticket that needs the person and the one that waits.
    expect(counts()).toEqual({ running: '2', ready: '2', held: '2', merging: '1', done: '2' });
    expect(document.querySelector('[data-passes]').textContent).toMatch(/^● supervisor · last pass just now · next pass \d\d:\d\d$/);
    fireEvent.click(screen.getByRole('button', { name: 'All repos' }));
    expect(go).toHaveBeenCalledWith('/repos');
  });
});

describe('the Queue board', () => {
  it('AC14 v switches to the board of five columns, each with its count, and back', async () => {
    await open();
    press('v');
    const cols = [...document.querySelectorAll('[data-column]')];
    expect(cols.map((c) => c.querySelector('h2').textContent)).toEqual(['◆Needs you1', '●Running2', '○Ready2', '▸Merging1', '·Waiting1']);
    expect(document.querySelector('[data-done]').textContent).toBe('✓ 2 done');
    expect(screen.getByRole('button', { name: 'Board' }).getAttribute('aria-pressed')).toBe('true');
    press('v');
    expect(document.querySelector('[data-board]')).toBeNull();
    expect(groups().length).toBe(6);
    // With a modifier it is not the shortcut.
    press('v', { metaKey: true });
    expect(document.querySelector('[data-board]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    expect(document.querySelector('[data-board]')).toBeTruthy();
  });

  it('v typed in a text field does not switch the view', async () => {
    await open();
    const input = document.createElement('input');
    document.body.appendChild(input);
    act(() => { fireEvent.keyDown(input, { key: 'v' }); });
    expect(document.querySelector('[data-board]')).toBeNull();
    input.remove();
  });
});

describe('reading the queue', () => {
  it('DS-1974 AC1: unread, the header holds the room of what the read brings, and its passes line is drawn afresh', async () => {
    client.clear();
    let answer;
    const get = vi.fn((url) => new Promise((ok) => { if (url.startsWith('/api/repos/')) answer = ok; }));
    render(<Queue path="/repos/acme__desk-skills" go={vi.fn()} routes={{ inbox: () => null, workers: () => null }} snapshot={{ at: ago(0), repos: [] }} get={get} />);
    const held = document.querySelector('[data-held-button]'), passes = document.querySelector('[data-passes]'), room = document.querySelector('[data-results]');
    expect([held.textContent, held.className.includes('invisible'), held.getAttribute('aria-hidden')]).toEqual(['Needs you', true, 'true']);
    expect(room.parentElement.previousElementSibling.className).toContain('min-w-44');
    await act(async () => { answer(json({ ...queue(), controls: { workers: 4, cap: 30 } })); });
    expect([held.isConnected, passes.isConnected, document.querySelector('[data-held-button]')]).toEqual([false, false, null]);
    expect(screen.getByRole('button', { name: 'Needs you, in the Inbox' }).className).toBe(held.className.replace(' invisible', ''));
    expect(document.querySelector('[data-workers]').className).toContain('min-w-44');
    // The count fills the room held for it.
    expect(document.querySelector('[data-results]')).toBe(room);
    expect(room.textContent).toBe('9 results');
  });

  it.each(['list', 'board'])('DS-1974 AC1: the roots that hold tickets arrive after the rows, and the %s is then drawn afresh, focus kept', async (view) => {
    client.clear();
    let map;
    const get = vi.fn((url) => (url.startsWith('/api/repos/') ? Promise.resolve(json(queue())) : new Promise((ok) => { map = ok; })));
    render(<Queue path="/repos/acme__desk-skills" go={vi.fn()} snapshot={{ at: ago(0), repos: [] }} get={get} />);
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    const shown = document.querySelector('[data-board]') ? 'board' : 'list';
    if (shown !== view) press('v');
    const at = (key) => document.querySelector(view === 'list' ? `[data-row="${key}"]` : `[data-card="${key}"]`);
    const was = at('DS-673');
    if (view === 'list') act(() => was.focus());
    await act(async () => { map(json({ at: ago(0), items: [{ key: 'DS-673', batch: null, held_by: 'The deploy key', who: 'You' }] })); });
    expect([was.isConnected, at('DS-673').querySelector('[data-held-by]').textContent.includes('The deploy key')]).toEqual([false, true]);
    if (view === 'list') expect(document.activeElement).toBe(at('DS-673'));
  });

  it.each(['list', 'board'])('DS-1974 AC1: a ticket renamed since the last read has the %s drawn afresh only where its title takes another line, focus kept', async (view) => {
    client.clear();
    // jsdom lays nothing out, so a title is given the height its words would take.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height() { return this.textContent.length > 40 ? 40 : 20; });
    const A = 'acme__desk-skills';
    let rows = ROWS;
    const get = vi.fn(async (url) => json(url.startsWith('/api/repos/') ? queue({ rows }) : {}));
    const page = (n) => <Queue path={`/repos/${A}`} go={vi.fn()} snapshot={{ at: ago(0), repos: [{ slug: A, ready: n }] }} get={get} />;
    const { rerender } = render(page(1));
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    if ((document.querySelector('[data-board]') ? 'board' : 'list') !== view) press('v');
    const at = (key) => document.querySelector(view === 'list' ? `[data-row="${key}"]` : `[data-card="${key}"]`);
    const was = at('DS-660');
    if (view === 'list') act(() => at('DS-673').focus());
    const rename = async (n, title) => {
      rows = ROWS.map((x) => (x.key === 'DS-660' ? { ...x, title } : x));
      await act(async () => { rerender(page(n)); });
      await waitFor(() => expect(at('DS-660').textContent).toContain(title));
    };
    await rename(2, 'A short title');
    expect(was.isConnected).toBe(true);
    await rename(3, 'A much longer title that takes a second line in its column');
    expect(was.isConnected).toBe(false);
    if (view === 'list') expect(document.activeElement).toBe(at('DS-673'));
    vi.restoreAllMocks();
  });

  it('DS-1974 AC1: a board card saved with no title has the board drawn afresh when one arrives', async () => {
    client.clear();
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height() { return this.textContent ? 20 : 0; });
    let title = null;
    const get = vi.fn(async (url) => json(url.startsWith('/api/repos/') ? queue({ rows: ROWS.map((x) => (x.key === 'DS-660' ? { ...x, title } : x)) }) : {}));
    const page = (n) => <Queue path="/repos/acme__desk-skills" go={vi.fn()} snapshot={{ at: ago(0), repos: [{ slug: 'acme__desk-skills', ready: n }] }} get={get} />;
    const { rerender } = render(page(1));
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    if (!document.querySelector('[data-board]')) press('v');
    const card = (key) => document.querySelector(`[data-card="${key}"]`), was = card('DS-615');
    expect(card('DS-660').querySelector('[data-title]').className).toBe('hidden');
    title = 'Its title';
    await act(async () => { rerender(page(2)); });
    await waitFor(() => expect(card('DS-660').textContent).toContain('Its title'));
    expect(was.isConnected).toBe(false);
    vi.restoreAllMocks();
  });

  it("DS-1974: a named batch's title, read, is drawn afresh with the line beside it", async () => {
    client.clear();
    let answer;
    const get = vi.fn((url) => new Promise((ok) => { if (url.startsWith('/api/repos/')) answer = ok; }));
    render(<Queue path="/repos/acme__desk-skills:DS-631" go={vi.fn()} snapshot={{ at: ago(0), repos: [] }} get={get} />);
    const line = document.querySelector('[data-passes-line]'), title = document.querySelector('h1');
    await act(async () => { answer(json({ ...queue(), name: 'desk-skills · the DS-631 epic' })); });
    await screen.findByRole('heading', { name: 'desk-skills · the DS-631 epic · Queue', level: 1 });
    expect([line.isConnected, title.isConnected, !!document.querySelector('[data-passes-line]')]).toEqual([false, false, true]);
  });

  it('DS-1974: the read stamp stands left of the header buttons, its words cut in a narrow window and never its Try again', async () => {
    client.clear();
    let down = false;
    const get = vi.fn(async (url) => { if (down) throw new Error('down'); return json(url.startsWith('/api/repos/') ? queue() : {}); });
    const page = (n) => <Queue path="/repos/acme__desk-skills" go={vi.fn()} snapshot={{ at: ago(0), repos: [{ slug: 'acme__desk-skills', ready: n }] }} get={get} />;
    const { rerender } = render(page(1));
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    down = true;
    rerender(page(2));
    const words = await screen.findByText(/Desk did not answer/);
    expect([words.className.includes('truncate'), words.nextElementSibling.className.includes('shrink-0')]).toEqual([true, true]);
    expect(words.closest('.desk-resource-stamp').nextElementSibling.textContent).toMatch(/^Unblock map/);
  });

  it("says so when the server doesn't know the repo", async () => {
    const get = vi.fn(async () => json({ error: { code: 'repo', message: 'That is not a configured repo or batch.' } }, 404));
    render(<Queue path="/repos/acme__nope" go={vi.fn()} snapshot={{ at: ago(0) }} get={get} />);
    expect((await screen.findByRole('alert')).textContent).toContain('That is not a configured repo or batch.');
    expect(get).toHaveBeenCalledWith('/api/repos/acme__nope');
  });

  it('asks for a named batch by its id', async () => {
    const get = vi.fn(async () => json(queue()));
    render(<Queue path="/repos/acme__desk-skills:DS-631" go={vi.fn()} snapshot={{ at: ago(0) }} get={get} />);
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    expect(get).toHaveBeenCalledWith('/api/repos/acme__desk-skills%3ADS-631');
  });

  it('DS-2091 AC2 AC4 By root has Refresh now, which reads Refreshing… until the new map is read', async () => {
    let map = mapBody();
    const get = vi.fn(async (url) => json(url === mapUrl(SLUG) ? map : url === `${mapUrl(SLUG)}/refresh` ? (map = { ...map, updating: true, refreshing: true }) : SHOP));
    render(<Queue path={`/repos/${SLUG}`} go={vi.fn()} snapshot={{ at: ago(0), repos: [] }} get={get} />);
    fireEvent.click(await screen.findByRole('button', { name: 'By root' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh now' }));
    expect((await screen.findByRole('button', { name: 'Refreshing…' })).getAttribute('aria-disabled')).toBe('true');
    map = { ...mapBody(), at: '2026-12-23T14:09:00.000Z' };
    await act(() => client.refetchQueries({ queryKey: [mapUrl(SLUG)] }));
    expect(await screen.findByRole('button', { name: 'Refresh now' })).toBeTruthy();
    expect(document.querySelector('[data-built]').textContent).toContain('Map built 14:09:00 UTC');
  });

  // The snapshot as connection.jsx leaves it after each event: only the slices the event names are new.
  const A = 'acme__desk-skills', B = 'acme__other';
  const SNAP = { at: ago(0), repos: [{ slug: A, ready: 2 }, { slug: B, ready: 1 }], tickets: { [A]: [], [B]: [] }, needs_you: { count: 1 } };
  const repoEvent = (s, slug) => ({ ...s, repos: s.repos.map((r) => (r.slug === slug ? { ...r, ready: r.ready + 1 } : r)) });
  const ticketsEvent = (s, slug) => ({ ...s, tickets: { ...s.tickets, [slug]: [{ key: 'X-1' }] } });
  const homeEvent = (s) => ({ ...s, needs_you: { count: s.needs_you.count + 1 } });
  // How many times `get` read the Queue; its unblock map is a read of its own.
  const reads = (get) => get.mock.calls.filter(([url]) => url.startsWith('/api/repos/')).length;
  const mountQueue = async (path = `/repos/${A}`) => {
    let q = queue();
    const get = vi.fn(async () => json(q));
    const view = render(<Queue path={path} go={vi.fn()} snapshot={SNAP} get={get} />);
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    const show = (snapshot) => view.rerender(<Queue path={path} go={vi.fn()} snapshot={snapshot} get={get} />);
    return { get, show, change: (next) => { q = next; } };
  };

  it("makes no request for an event that changes only another repo, or the machine's figures", async () => {
    const { get, show } = await mountQueue();
    let s = SNAP;
    for (const step of [(x) => repoEvent(x, B), (x) => ticketsEvent(x, B), homeEvent]) { s = step(s); show(s); }
    await act(async () => {});
    expect(reads(get)).toBe(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("reads the queue again, once, when its own repo's summary or tickets change", async () => {
    const { get, show, change } = await mountQueue();
    expect(rowsIn('ready')).toEqual(['DS-615', 'DS-660']);
    change(queue({ rows: ROWS.filter((x) => x.key !== 'DS-660') }));
    const s = repoEvent(SNAP, A);
    show(s);
    await waitFor(() => expect(rowsIn('ready')).toEqual(['DS-615']));
    expect(reads(get)).toBe(2);
    show(ticketsEvent(s, A));
    await waitFor(() => expect(reads(get)).toBe(3));
  });

  it('reads a repo with no batch again once home stops listing it, not for other repos leaving the list', async () => {
    const idle = 'acme__idle';
    const get = vi.fn(async () => json({ ...queue({ rows: [] }), id: idle, slug: idle, name: 'idle', repo: 'idle' }));
    const at = { at: ago(0), repos: [{ slug: A, ready: 2 }], tickets: { [A]: [] }, no_batch: ['idle', 'spare'] };
    const view = render(<Queue path={`/repos/${idle}`} go={vi.fn()} snapshot={at} get={get} />);
    await screen.findByRole('heading', { name: 'idle · Queue', level: 1 });
    const show = (snapshot) => view.rerender(<Queue path={`/repos/${idle}`} go={vi.fn()} snapshot={snapshot} get={get} />);
    show({ ...at, no_batch: ['idle'] });
    show({ ...at, no_batch: ['idle'], needs_you: { count: 2 } });
    await act(async () => {});
    expect(reads(get)).toBe(1);
    show({ ...at, no_batch: [] });
    await waitFor(() => expect(reads(get)).toBe(2));
  });

  it("reads a named batch's queue again for its repo's events only", async () => {
    const { get, show } = await mountQueue(`/repos/${A}:DS-631`);
    show(repoEvent(SNAP, B));
    await act(async () => {});
    expect(reads(get)).toBe(1);
    show(ticketsEvent(SNAP, A));
    await waitFor(() => expect(reads(get)).toBe(2));
  });

  it('says a pass time the way the headers do', () => {
    expect([0, 5, 59, 60, 125, 1440 * 3].map((m) => passAgo(ago(m), NOW))).toEqual(['just now', '5m ago', '59m ago', '1h ago', '2h ago', '3d ago']);
  });
});

describe('two repos\' Queues (DS-1880)', () => {
  const ROUTES = { ticket: () => null, workers: () => null, inbox: () => null };
  const bodies = (more = {}) => ({ '/api/repos/acme__alpha': [ALPHA], '/api/repos/acme__beta': [BETA], ...more });
  const mount = (answers = bodies(), path = '/repos/acme__alpha') => {
    const get = vi.fn(async (url) => { const a = answers[url]; if (!a) throw new Error('down'); return json(...a); });
    const go = vi.fn();
    const draw = (p) => <Queue path={p} go={go} snapshot={{ at: ago(0), repos: [] }} routes={ROUTES} get={get} />;
    const view = render(draw(path));
    return { go, get, to: (p) => view.rerender(draw(p)), leave: view.unmount };
  };
  const title = (name) => screen.findByRole('heading', { name: `${name} · Queue`, level: 1 });
  const REFUSED = [{ error: { code: 'repo', message: 'That is not a configured repo or batch.' } }, 404];

  it("AC1 the counts, rows and results are the selected repo's own, before and after the selection changes", async () => {
    const { to } = mount();
    await title('alpha');
    await waitFor(() => expect(counts()).toEqual({ running: '3', ready: '12', held: '1', merging: '1', done: '1' }));
    // A running row's stage has its own column, so its last decision is when that began.
    expect([...document.querySelector('[data-row="AL-1"]').children].slice(3, 7).map((td) => td.textContent)).toEqual(['Running', '3/9 Implement', '–', 'At this stage since 07:40']);
    // Done is folded, so its one row is counted and not listed.
    expect(keys()).toHaveLength(17);
    expect(keys().every((k) => k.startsWith('AL-'))).toBe(true);
    expect(document.querySelector('[data-results]').textContent).toBe('18 results');
    to('/repos/acme__beta');
    await title('beta');
    expect(counts()).toEqual({ running: '2', ready: '2', held: '1', merging: '1', done: '0' });
    expect(keys()).toHaveLength(6);
    expect(keys().every((k) => k.startsWith('BE-'))).toBe(true);
    expect(document.querySelector('[data-results]').textContent).toBe('6 results');
    expect(document.body.textContent).not.toMatch(/AL-|alpha/);
  });

  it("AC1 each repo's Needs you, tickets and workers open under its own name", async () => {
    const { go } = mount(bodies(), '/repos/acme__beta');
    await screen.findByText('BE-1 work');
    fireEvent.click(screen.getByRole('button', { name: 'Needs you, in the Inbox' }));
    fireEvent.click(document.querySelector('[data-row="BE-3"]'));
    fireEvent.click(within(document.querySelector('[data-row="BE-1"]')).getByRole('button', { name: '3/9 Implement' }));
    fireEvent.click(screen.getByRole('button', { name: 'Workers' }));
    expect(go.mock.calls).toEqual([['/inbox/repo/beta'], ['/t/beta/BE-3'], ['/workers/beta/BE-1'], ['/workers']]);
  });

  it('AC2 an empty queue says it is empty, with every count at 0 and no row from the repo before', async () => {
    const empty = { ...BETA, rows: [], figures: { ...BETA.figures, needs_you: 0, running: 0, ready: 0, merging: 0 } };
    const { to } = mount(bodies({ '/api/repos/acme__beta': [empty] }));
    await screen.findByText('AL-1 work');
    to('/repos/acme__beta');
    await title('beta');
    expect(document.querySelector('[data-empty]').textContent).toBe('No tickets in beta’s queue. New ones show here once a pass adds them.');
    expect([...new Set(Object.values(counts()))]).toEqual(['0']);
    expect(keys()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/AL-|alpha/);
  });

  it('AC2 a repo with no batch says how to start one', async () => {
    mount(bodies({ '/api/repos/acme__beta': [{ ...BETA, rows: [], figures: null, passes: null }] }), '/repos/acme__beta');
    expect((await screen.findByText(/has no batch yet/)).textContent).toBe('beta has no batch yet. Run /desk-autopilot in it to start one.');
  });

  it.each([
    ['the server refuses', REFUSED, 'That is not a configured repo or batch.'],
    ['the server does not answer for', undefined, "The server didn't answer."],
    ['cannot be read by desk', [{ ...BETA, error: 'Unexpected end of JSON input', figures: null, passes: null, controls: null, rows: [] }], "desk can't read beta's queue: Unexpected end of JSON input"],
  ])('AC2 a queue %s shows why, a dash for each count, and nothing of the repo before', async (_, answer, why) => {
    const { to } = mount(bodies({ '/api/repos/acme__beta': answer }));
    await screen.findByText('AL-1 work');
    const ACTS = ['Needs you, in the Inbox', 'Turn off…', 'More workers'];
    for (const name of ACTS) expect(screen.getByRole('button', { name })).toBeTruthy();
    to('/repos/acme__beta');
    await title('beta');
    expect((await screen.findByRole('alert')).textContent).toContain(why);
    expect([...new Set(Object.values(counts()))]).toEqual(['—']);
    expect(keys()).toEqual([]);
    expect(document.querySelector('[data-results]').textContent).toBe('');
    // Nothing of a queue that can't be read may be acted on.
    for (const name of ACTS) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(document.body.textContent).not.toMatch(/AL-|alpha/);
  });

  it('AC3 the ticket opened is focused when its Queue is opened again, in a row that can be moved and one that cannot', async () => {
    const { go, leave } = mount();
    await screen.findByText('AL-1 work');
    const rowOf = (key) => document.querySelector(`[data-row="${key}"]`);
    // A ready row takes focus itself, and ↩ opens it.
    act(() => rowOf('AL-5').focus());
    fireEvent.keyDown(rowOf('AL-5'), { key: 'Enter' });
    expect(go).toHaveBeenLastCalledWith('/t/alpha/AL-5');
    leave();
    const second = mount();
    expect(document.activeElement).toBe(rowOf('AL-5'));
    // A running one keeps its place in the order, so its key's link has the focus.
    const link = () => within(rowOf('AL-2')).getByRole('link', { name: 'AL-2' });
    act(() => link().focus());
    fireEvent.click(link());
    expect(second.go).toHaveBeenLastCalledWith('/t/alpha/AL-2');
    second.leave();
    mount();
    expect(document.activeElement).toBe(link());
  });

  it('AC3 the search and the filter are kept with it, so the ticket is still listed', async () => {
    const { leave } = mount();
    await screen.findByText('AL-1 work');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a ticket' }), { target: { value: 'al-1' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by status' }), { target: { value: 'ready' } });
    expect(keys()).toEqual(['AL-10', 'AL-11', 'AL-12', 'AL-13', 'AL-14', 'AL-15']);
    act(() => document.querySelector('[data-row="AL-12"]').focus());
    leave();
    mount();
    expect(keys()).toEqual(['AL-10', 'AL-11', 'AL-12', 'AL-13', 'AL-14', 'AL-15']);
    expect(document.activeElement).toBe(document.querySelector('[data-row="AL-12"]'));
  });

  it('AC3 a ticket opened from the board is focused when its Queue is opened again as a board', async () => {
    const { go, leave } = mount();
    await screen.findByText('AL-1 work');
    press('v');
    const link = () => within(document.querySelector('[data-card="AL-5"]')).getByRole('link', { name: 'AL-5' });
    act(() => link().focus());
    fireEvent.click(link());
    expect(go).toHaveBeenLastCalledWith('/t/alpha/AL-5');
    leave();
    mount();
    expect(document.activeElement).toBe(link());
  });

  it('a search that matches again after matching nothing keeps the focus of the person typing it', async () => {
    mount();
    await screen.findByText('AL-1 work');
    act(() => document.querySelector('[data-row="AL-5"]').focus());
    const search = screen.getByRole('searchbox', { name: 'Find a ticket' });
    act(() => search.focus());
    fireEvent.change(search, { target: { value: 'AL-5x' } });
    expect(document.querySelector('[data-no-matches]')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'AL-5' } });
    expect(keys()).toEqual(['AL-5']);
    expect(document.activeElement).toBe(search);
  });

  it('a filter opens a folded group, and one that matches nothing offers to clear it', async () => {
    mount();
    await screen.findByText('AL-1 work');
    const filter = screen.getByRole('combobox', { name: 'Filter by status' });
    fireEvent.change(filter, { target: { value: 'done' } });
    expect(keys()).toEqual(['AL-18']);
    expect(document.querySelector('[data-results]').textContent).toBe('1 result');
    fireEvent.change(filter, { target: { value: 'waiting' } });
    expect(document.querySelector('[data-no-matches]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(filter.value).toBe('');
    expect(keys()).toHaveLength(17);
  });
});

describe('a ticket row opens its ticket page (DS-1044)', () => {
  const mount = async (routes, q = queue()) => {
    const get = vi.fn(async () => json(q));
    const go = vi.fn();
    render(<Queue path="/repos/acme__desk-skills" go={go} snapshot={{ at: ago(0), repos: [] }} routes={routes} get={get} />);
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    return go;
  };
  const rowOf = (key) => document.querySelector(`[data-row="${key}"]`);

  it('AC4 clicking a ticket row opens its ticket page', async () => {
    const go = await mount({ ticket: () => null });
    fireEvent.click(rowOf('DS-660').querySelector('[data-need]'));
    expect(go.mock.calls).toEqual([['/t/desk-skills/DS-660']]);
    go.mockClear();
    fireEvent.click(within(rowOf('DS-660')).getByRole('link', { name: 'DS-660' }));
    expect(go.mock.calls).toEqual([['/t/desk-skills/DS-660']]);
  });

  it('a row that is not a ticket, or a window with no ticket page yet, opens nothing', async () => {
    const go = await mount({ ticket: () => null }, queue({ rows: [...ROWS, item('desk-skills:deploy', 'step', 'needs')] }));
    fireEvent.click(rowOf('desk-skills:deploy'));
    expect(go).not.toHaveBeenCalled();
    cleanup();
    const without = await mount({});
    fireEvent.click(rowOf('DS-660'));
    expect(without).not.toHaveBeenCalled();
  });

  it('a GitHub issue ticket\'s row and key open its ticket page too', async () => {
    const go = await mount({ ticket: () => null }, queue({ rows: [...ROWS, row('issue-212', 'ready')] }));
    fireEvent.click(rowOf('issue-212').querySelector('[data-need]'));
    expect(go.mock.calls).toEqual([['/t/desk-skills/issue-212']]);
    go.mockClear();
    fireEvent.click(within(rowOf('issue-212')).getByRole('link', { name: 'issue-212' }));
    expect(go.mock.calls).toEqual([['/t/desk-skills/issue-212']]);
  });

  it('the board\'s ticket keys open the ticket page too', async () => {
    const go = await mount({ ticket: () => null });
    press('v');
    fireEvent.click(within(document.querySelector('[data-column="ready"]')).getByRole('link', { name: 'DS-660' }));
    expect(go).toHaveBeenCalledWith('/t/desk-skills/DS-660');
  });
});
