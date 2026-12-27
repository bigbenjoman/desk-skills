import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Queue } from './queue.jsx';
import { MOVED_MS, RETRY_MS, STAGE_MS, movedText, workersSet } from './queue-writes.jsx';
import { json } from './test-server.js';

const NOW = Date.now();
const row = (key, group, more = {}) => ({ key, group, state: group, pos: null, need: '', holders: [], behind: [],
  starts: '—', ships: '—', title: `${key} title`, lane: 'A', size: 'M', ...more });
const DS615 = row('DS-615', 'ready', { pos: 6, need: 'waits for DS-606 (shared files)', holders: ['DS-606'], starts: 'today 11:55', ships: 'today 17:34' });
const ROWS = [
  row('DS-676', 'running', { pos: 2, need: 'stage 4/9 Verify since 09:53', starts: 'running', ships: 'today 13:03' }),
  row('DS-606', 'running', { pos: 7, starts: 'running' }),
  row('DS-660', 'ready', { pos: 5, need: 'waits for a free worker', starts: 'today 12:40' }),
  DS615,
  row('DS-640', 'waiting', { pos: 1, need: 'behind DS-606', behind: ['DS-606'] }),
];
const queue = ({ name = 'desk-skills', slug = 'acme__desk-skills', controls = { workers: 4, cap: 30, running: 4 }, passes = {}, needs = 14 } = {}) => ({
  v: 1, id: slug, slug, name, repo: name, jira_browse: null, error: null, rows: ROWS, controls,
  figures: { needs_you: needs, running: 2, ready: 2, merging: 0, waiting: 1, done: 0, workers: { running: 2, allowed: 4, cap: 30, ready_no_place: 0 } },
  passes: { live: true, last: new Date(NOW).toISOString(), next: null, run_by: 'supervisor', supervisor_off: false, ...passes },
});

// The server: the queue read, answered by `read()`, and each POST answered by `answer(route, body)` (a
// Response, or a promise of one).
async function open(q = queue(), answer = () => json({ exit: 0, stdout: '', stderr: '' }), read = () => json(q)) {
  const posts = [];
  const get = vi.fn(async (url, o) => {
    if (o?.method === 'POST') {
      const body = JSON.parse(o.body);
      posts.push([url.replace(`/api/repos/${q.slug}/`, ''), body]);
      return answer(url.split('/').pop(), body);
    }
    return read();
  });
  // Each draw carries a new ticket list for this repo, as a `tickets` event leaves the snapshot.
  const draw = (at) => <Queue path={`/repos/${q.slug}`} go={vi.fn()} snapshot={{ at: new Date(at).toISOString(), repos: [], tickets: { [q.slug]: [] } }} get={get} />;
  const { rerender } = render(draw(NOW));
  await screen.findByRole('heading', { name: `${q.name} · Queue`, level: 1 });
  // The queue read again, as a change to its repo on the stream makes it.
  let reads = 0;
  const reread = () => act(async () => { rerender(draw(NOW + ++reads)); });
  return { posts, get, reread };
}
const rowsIn = (g) => [...document.querySelectorAll(`[data-group="${g}"] [data-row]`)].map((r) => r.dataset.row);
const rowOf = (key) => document.querySelector(`[data-row="${key}"]`);
const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };
const drag = (from, onto) => {
  fireEvent.dragStart(rowOf(from).querySelector('[data-grip]'));
  fireEvent.dragOver(rowOf(onto));
  fireEvent.drop(rowOf(onto));
};
const LOCKED = () => json({ exit: 11, stdout: '', stderr: 'queue: the queue is locked by pid 42, which has held it past the 10s wait: nothing was changed.\n', lock: true }, 409);

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('moving a ticket', () => {
  it('AC1 a drag to position 1 moves the row at once, showing Moving… until the command exits', async () => {
    const answer = deferred();
    const { posts } = await open(queue(), () => answer.p);
    expect(rowsIn('ready')).toEqual(['DS-660', 'DS-615']);
    await act(async () => { drag('DS-615', 'DS-640'); });
    expect(posts).toEqual([['move', { key: 'DS-615', to: 1, batch: null }]]);
    expect(rowsIn('ready')).toEqual(['DS-615', 'DS-660']);
    expect(rowOf('DS-615').dataset.moving).toBe('true');
    expect(rowOf('DS-615').children[0].textContent).toBe('Moving…');
    await act(async () => { answer.resolve(json({ exit: 0, stdout: '', stderr: '', row: { ...DS615, pos: 1 } })); });
    expect(rowOf('DS-615').dataset.moving).toBeUndefined();
  });

  it('AC2 a move that exits 0 says where it went and why it may still wait, for 4 s', async () => {
    await open(queue(), () => json({ exit: 0, stdout: '', stderr: '', row: { ...DS615, pos: 1 } }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { drag('DS-615', 'DS-640'); });
    await flush();
    const line = document.querySelector('[data-moved]');
    expect(line.textContent).toBe('DS-615 is now first. It still waits for DS-606 (collides), so it starts at today 11:55.');
    await flush(MOVED_MS - 1);
    expect(document.querySelector('[data-moved]')).toBeTruthy();
    await flush(1);
    expect(document.querySelector('[data-moved]')).toBeNull();
  });

  it('AC3 a move that exits non-zero puts the row back in its old place', async () => {
    await open(queue(), () => json({ exit: 11, stdout: '', stderr: 'queue: DS-615 is running: its worker has started\n', lock: false }, 409));
    await act(async () => { drag('DS-615', 'DS-640'); });
    expect(rowsIn('ready')).toEqual(['DS-660', 'DS-615']);
    expect(rowOf('DS-615').children[0].textContent).toBe('6');
    expect(document.querySelector('[data-move-alert]').textContent).toBe('▲Couldn\'t move DS-615: DS-615 is running: its worker has startedTry again');
  });

  it('AC4 refused for the queue lock, it says so, tries twice more 3 s apart, then offers Try again', async () => {
    const { posts } = await open(queue(), LOCKED);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { drag('DS-615', 'DS-640'); });
    await flush();
    const alertText = () => document.querySelector('[data-move-alert]')?.textContent;
    expect(alertText()).toBe("▲Couldn't move DS-615: a pass holds the queue lock. Trying again in 3 s.");
    expect(rowsIn('ready')).toEqual(['DS-660', 'DS-615']);
    expect(posts.length).toBe(1);
    await flush(RETRY_MS - 1);
    expect(posts.length).toBe(1);
    await flush(1);
    expect(posts.length).toBe(2);
    await flush(RETRY_MS);
    expect(posts.length).toBe(3);
    expect(alertText()).toBe("▲Couldn't move DS-615: a pass holds the queue lock.Try again");
    await flush(RETRY_MS * 3);
    expect(posts.length).toBe(3);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    await flush();
    expect(posts.length).toBe(4);
    expect(posts.every(([route, body]) => route === 'move' && body.key === 'DS-615' && body.to === 1)).toBe(true);
  });

  it('AC5 a running row has no drag handle, and says running tickets keep their place', async () => {
    await open();
    expect(rowOf('DS-676').querySelector('[data-grip]')).toBeNull();
    expect(rowOf('DS-676').children[0].title).toBe('Running tickets keep their place');
    expect(rowOf('DS-615').querySelector('[data-grip]')).toBeTruthy();
    expect(rowOf('DS-615').children[0].title).toBe('');
  });

  it('AC6 ⌥⇧↑ on the focused row sends it to the top, as a drag there would; ⌥⇧↓ to the bottom, ⌥↑ ⌥↓ one place', async () => {
    const { posts, reread } = await open();
    const keys = [{ shiftKey: true, key: 'ArrowUp' }, { shiftKey: true, key: 'ArrowDown' }, { key: 'ArrowUp' }, { key: 'ArrowDown' }];
    rowOf('DS-615').focus();
    for (const k of keys) {
      // Focused once: a move keeps the row it moved, so each press reaches it.
      await act(async () => { fireEvent.keyDown(document.activeElement, { altKey: true, ...k }); });
      expect(document.activeElement).toBe(rowOf('DS-615'));
      await reread();
    }
    expect(posts.map(([, b]) => b.to)).toEqual([1, 'last', 5, 7]);
    // Without ⌥ the arrows move nothing.
    await act(async () => { fireEvent.keyDown(rowOf('DS-615'), { key: 'ArrowUp', shiftKey: true }); });
    expect(posts.length).toBe(4);
  });

  it('⌥↓ and ⌥⇧↓ on the last place in the batch move nothing, as ⌥↑ on the first does', async () => {
    const epic = row('DS-700', 'ready', { pos: 9, batch: 'ds-691' });
    const { posts } = await open({ ...queue(), rows: [row('DS-660', 'ready', { pos: 1 }), { ...DS615, pos: 2 }, epic] });
    for (const k of [{ key: 'ArrowDown' }, { shiftKey: true, key: 'ArrowDown' }]) {
      await act(async () => { fireEvent.keyDown(rowOf('DS-615'), { altKey: true, ...k }); });
    }
    await act(async () => { fireEvent.keyDown(rowOf('DS-660'), { altKey: true, key: 'ArrowUp' }); });
    expect(posts).toEqual([]);
  });

  it('AC1 a drag onto the running row at position 1 puts the ticket first', async () => {
    const first = row('DS-676', 'running', { pos: 1, starts: 'running' });
    const { posts } = await open({ ...queue(), rows: [first, row('DS-660', 'ready', { pos: 2 }), { ...DS615, pos: 3 }] });
    await act(async () => { drag('DS-615', 'DS-676'); });
    expect(posts).toEqual([['move', { key: 'DS-615', to: 1, batch: null }]]);
  });

  it("a drag onto another batch's row moves nothing, since each batch counts its own places", async () => {
    const epic = row('DS-700', 'ready', { pos: 1, batch: 'ds-691' });
    const { posts } = await open({ ...queue(), rows: [...ROWS, epic] });
    await act(async () => { drag('DS-615', 'DS-700'); });
    expect(posts).toEqual([]);
    await act(async () => { drag('DS-700', 'DS-640'); });
    expect(posts).toEqual([]);
  });

  it('a move that took stays drawn where it went, and takes no other move, until the queue reads again', async () => {
    const { posts, reread } = await open(queue(), () => json({ exit: 0, stdout: '', stderr: '', row: { ...DS615, pos: 1 } }));
    await act(async () => { drag('DS-615', 'DS-640'); });
    expect(rowsIn('ready')).toEqual(['DS-615', 'DS-660']);
    expect(rowOf('DS-615').dataset.moving).toBeUndefined();
    await act(async () => { fireEvent.keyDown(rowOf('DS-660'), { altKey: true, key: 'ArrowUp' }); });
    expect(posts.length).toBe(1);
    await reread();
    expect(rowsIn('ready')).toEqual(['DS-660', 'DS-615']);
    await act(async () => { fireEvent.keyDown(rowOf('DS-660'), { altKey: true, key: 'ArrowUp' }); });
    expect(posts.length).toBe(2);
  });

  it('a move down is drawn where queue.mjs puts it, after the row it was dropped on', async () => {
    const answer = deferred();
    const { posts } = await open(queue(), () => answer.p);
    await act(async () => { drag('DS-660', 'DS-615'); });
    expect(posts).toEqual([['move', { key: 'DS-660', to: 6, batch: null }]]);
    expect(rowsIn('ready')).toEqual(['DS-615', 'DS-660']);
  });

  it('a finishing row keeps its place: no drag handle, no keys', async () => {
    const { posts } = await open({ ...queue(), rows: [...ROWS, row('DS-680', 'waiting', { state: 'finishing', pos: 3 })] });
    expect(rowOf('DS-680').querySelector('[data-grip]')).toBeNull();
    expect(rowOf('DS-680').children[0].title).toBe('Running tickets keep their place');
    await act(async () => { fireEvent.keyDown(rowOf('DS-680'), { altKey: true, shiftKey: true, key: 'ArrowUp' }); });
    expect(posts).toEqual([]);
  });

  it('says where a moved ticket went when it waits on nothing, or on a blocker', () => {
    expect(movedText('DS-660', { ...DS615, key: 'DS-660', pos: 3, holders: [] })).toBe('DS-660 is now at position 3.');
    expect(movedText('DS-640', { ...DS615, holders: [], behind: ['DS-606'], pos: 1, starts: '—' })).toBe('DS-640 is now first. It still waits for DS-606.');
  });
});

describe('the workers stepper', () => {
  const at1011 = () => { const d = new Date(); d.setHours(10, 11, 0, 0); return d.toISOString(); };

  it('AC7 two presses of + and 1.5 s set 6 workers with desk\'s command, and say how many more start and when', async () => {
    const { posts } = await open(queue(), () => json({ exit: 0, stdout: '', stderr: '', n: 6, running: 4, room: 20, next_pass_at: at1011() }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const group = screen.getByRole('group', { name: 'Workers' });
    fireEvent.click(within(group).getByRole('button', { name: 'More workers' }));
    fireEvent.click(within(group).getByRole('button', { name: 'More workers' }));
    expect(group.querySelector('output').textContent).toBe('6');
    await flush(STAGE_MS - 1);
    expect(posts).toEqual([]);
    await flush(1);
    expect(posts).toEqual([['workers', { n: 6 }]]);
    expect(document.querySelector('[data-workers-note]').textContent).toBe('Workers set to 6. Up to 2 more start at the next pass (10:11).');
  });

  it('a count set shows until the queue reads again, then the read\'s count, and the next click builds on that', async () => {
    const q = queue();
    const { posts, reread } = await open(q, () => json({ exit: 0, stdout: '', stderr: '', n: 5, running: 4, room: 20, next_pass_at: null }));
    const group = screen.getByRole('group', { name: 'Workers' });
    fireEvent.click(within(group).getByRole('button', { name: 'More workers' }));
    await act(async () => { fireEvent.keyDown(group, { key: 'Enter' }); });
    expect(posts).toEqual([['workers', { n: 5 }]]);
    expect(group.querySelector('output').textContent).toBe('5');
    // Another writer set 3 before the queue read again.
    q.controls = { workers: 3, cap: 30, running: 4 };
    await reread();
    expect(group.querySelector('output').textContent).toBe('3');
    fireEvent.click(within(group).getByRole('button', { name: 'More workers' }));
    await act(async () => { fireEvent.keyDown(group, { key: 'Enter' }); });
    expect(posts).toEqual([['workers', { n: 5 }], ['workers', { n: 4 }]]);
  });

  it('a read already on its way when the count was set does not undo it', async () => {
    const q = queue();
    let slow = null;
    // A held read answers with the queue as it was when the read went out.
    const read = () => { const r = json(q); return slow ? slow.p.then(() => r) : r; };
    const { posts, reread } = await open(q, () => json({ exit: 0, stdout: '', stderr: '', n: 5, running: 4, room: 20, next_pass_at: null }), read);
    slow = deferred();
    await reread();
    const group = screen.getByRole('group', { name: 'Workers' });
    fireEvent.click(within(group).getByRole('button', { name: 'More workers' }));
    await act(async () => { fireEvent.keyDown(group, { key: 'Enter' }); });
    expect(posts).toEqual([['workers', { n: 5 }]]);
    // The read that went out before the set lands, still saying 4.
    const held = slow;
    slow = null;
    await act(async () => { held.resolve(); await held.p; });
    await act(async () => {});
    expect(group.querySelector('output').textContent).toBe('5');
    q.controls = { workers: 3, cap: 30, running: 4 };
    await reread();
    expect(group.querySelector('output').textContent).toBe('3');
  });

  it('Enter sets the staged count at once', async () => {
    const { posts } = await open();
    const group = screen.getByRole('group', { name: 'Workers' });
    fireEvent.click(within(group).getByRole('button', { name: 'More workers' }));
    await act(async () => { fireEvent.keyDown(group, { key: 'Enter' }); });
    expect(posts).toEqual([['workers', { n: 5 }]]);
  });

  it('DS-1974 AC1: a cap of one digit keeps the room of two, so a wider one moves nothing', async () => {
    await open(queue({ controls: { workers: 4, cap: 6, running: 4 } }));
    const cap = document.querySelector('[data-cap]');
    expect([cap.textContent, cap.parentElement.textContent, cap.className]).toEqual(['6', 'of 6', 'inline-block min-w-[2ch]']);
  });

  it("AC8 at the repo's cap of 30, + is off and says where the cap changes", async () => {
    await open(queue({ controls: { workers: 30, cap: 30, running: 4 } }));
    const plus = screen.getByRole('button', { name: 'More workers' });
    expect(plus.disabled).toBe(true);
    expect(plus.parentElement.closest('[title]').title).toBe("30 is this repo's cap. Change the cap in /desk-setup.");
  });

  it('AC9 12 more than the machine has room for is allowed, and says only 7 can start', async () => {
    const { posts } = await open(queue(), () => json({ exit: 0, stdout: '', stderr: '', n: 16, running: 4, room: 7, next_pass_at: null }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: 'More workers' }));
    await flush(STAGE_MS);
    expect(posts).toEqual([['workers', { n: 16 }]]);
    expect(document.querySelector('[data-workers-note]').textContent).toBe('Workers set to 16. The machine has room for 7 more workers, so only 7 can start.');
    expect(workersSet({ n: 3, running: 4 })).toBe('Workers set to 3.');
  });

  it('AC10 setting 0 asks in place first, and sets nothing until Pause new work', async () => {
    const { posts } = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const down = () => { for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'Fewer workers' })); };
    down();
    await flush(STAGE_MS);
    const ask = document.querySelector('[data-confirm="workers"]');
    expect(ask.textContent).toBe('Set workers to 0? Running workers finish; nothing new starts.Pause new workKeep 4');
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Keep 4' }));
    expect(document.querySelector('[data-confirm]')).toBeNull();
    expect(document.querySelector('[data-workers] output').textContent).toBe('4');
    down();
    await flush(STAGE_MS);
    expect(posts).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause new work' })); });
    await flush();
    expect(posts).toEqual([['workers', { n: 0 }]]);
  });

  it("a refused count says desk's reason and shows the count desk has", async () => {
    await open(queue(), () => json({ error: { code: 'n', message: "30 is this repo's cap. Change the cap in /desk-setup." } }, 400));
    const group = screen.getByRole('group', { name: 'Workers' });
    fireEvent.click(within(group).getByRole('button', { name: 'More workers' }));
    await act(async () => { fireEvent.keyDown(group, { key: 'Enter' }); });
    expect(screen.getByRole('alert').textContent).toBe("Couldn't set workers to 5: 30 is this repo's cap. Change the cap in /desk-setup.");
    expect(group.querySelector('output').textContent).toBe('4');
  });
});

describe('the supervisor', () => {
  const sw = (passes = {}) => queue({ name: 'studia-web', slug: 'acme__studia-web', passes });

  it('AC11 Turn off… asks for studia-web typed, and Turn off supervisor stays off until it is', async () => {
    const { posts } = await open(sw());
    fireEvent.click(screen.getByRole('button', { name: 'Turn off…' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Turn off the supervisor for studia-web?');
    expect(dialog.querySelector('#typed-confirm-body').textContent).toBe('No passes will run for studia-web. Running workers finish, but nothing new starts and no one checks PRs until you turn it back on. A merge driver it started keeps merging green PRs until it is stopped. 14 items already wait for you here.');
    expect(within(dialog).getByText('Type studia-web to confirm')).toBeTruthy();
    const off = within(dialog).getByRole('button', { name: 'Turn off supervisor' });
    expect(off.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'studia-we' } });
    expect(off.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'studia-web' } });
    expect(off.disabled).toBe(false);
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it running' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts).toEqual([]);
  });

  it("AC12 once uninstalled, studia-web's Queue says nothing moves", async () => {
    const { posts } = await open(sw());
    fireEvent.click(screen.getByRole('button', { name: 'Turn off…' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'studia-web' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off supervisor' })); });
    expect(posts).toEqual([['supervisor', { on: false, confirm: 'studia-web' }]]);
    expect(document.querySelector('[data-banner="supervisor-off"]').children[1].textContent).toBe('The supervisor is off for studia-web, so nothing moves.');
    expect(screen.queryByRole('button', { name: 'Turn off…' })).toBeNull();
  });

  it('AC13 with it off, Turn on installs it with no typing and says when the first pass runs', async () => {
    const { posts } = await open(sw({ live: false, supervisor_off: true }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on' })); });
    expect(posts).toEqual([['supervisor', { on: true }]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[data-supervisor-note]').textContent).toBe('Supervisor on. The first pass runs within 3 min.');
    expect(document.querySelector('[data-banner="supervisor-off"]')).toBeNull();
  });

  it('a Queue a session runs offers no Turn off…, since no supervisor runs its passes', async () => {
    await open(sw({ run_by: 'session' }));
    expect(screen.queryByRole('button', { name: 'Turn off…' })).toBeNull();
  });

  it("a supervisor write still running when the Queue changes leaves the next Queue's state alone", async () => {
    const answer = deferred();
    const get = vi.fn(async (url, o) => (o?.method === 'POST' ? answer.p : json(url.includes('acme__studia-web') ? sw() : queue())));
    const { rerender } = render(<Queue path="/repos/acme__studia-web" go={vi.fn()} snapshot={{ at: new Date(NOW).toISOString(), repos: [] }} get={get} />);
    await screen.findByRole('heading', { name: 'studia-web · Queue', level: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Turn off…' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'studia-web' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off supervisor' })); });
    rerender(<Queue path="/repos/acme__desk-skills" go={vi.fn()} snapshot={{ at: new Date(NOW).toISOString(), repos: [] }} get={get} />);
    await screen.findByRole('heading', { name: 'desk-skills · Queue', level: 1 });
    await act(async () => { answer.resolve(json({ exit: 0, stdout: '', stderr: '' })); });
    expect(document.querySelector('[data-banner="supervisor-off"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn off…' })).toBeTruthy();
  });

  it("a refusal says desk's reason and leaves the supervisor as it was", async () => {
    await open(sw({ live: false, supervisor_off: true }), () => json({ exit: 1, stdout: '', stderr: 'supervisor: launchctl bootstrap failed\n' }, 500));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on' })); });
    expect(screen.getByRole('alert').textContent).toBe("Couldn't turn the supervisor on: launchctl bootstrap failed");
    expect(document.querySelector('[data-banner="supervisor-off"]')).toBeTruthy();
  });
});
