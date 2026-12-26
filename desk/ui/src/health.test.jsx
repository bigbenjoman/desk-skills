import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Health, healthLine } from './health.jsx';
import { client } from './resources.js';

const at = (h, m) => new Date(2026, 10, 28, h, m).toISOString();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (id, text) => ({ id, name: id, state: 'ok', text });
const DESK_OK = { id: 'desk', name: 'desk', state: 'ok', text: 'Desk c47f43ab · up to date with main · every supervisor and merge driver runs the installed code', at: at(10, 5) };
const PASSING = [ok('gh', 'desk-skills'), ok('jira', 'studia-web, studia-zendesk'), ok('claude', 'desk-skills, studia-web'), ok('codex', 'desk-skills'),
  ok('disk', '212 GB free (floor 20 GB)'), ok('database', 'studia-web'), ok('reviewer', 'desk posts verdicts as bigbenjoman')];

// `read` answers the checks alone: the read of what Desk holds (restart.test.jsx) finds no route.
const checksOnly = (read) => async (url) => (url === '/api/restart' ? json({ error: { message: 'No such route.' } }, 404) : read());

function open(body, status = 200) {
  const get = vi.fn(async (url) => (url === '/api/health' ? json(body, status) : json({ error: { message: 'No such route.' } }, 404)));
  render(<Health snapshot={{ at: at(10, 8) }} get={get} />);
  return get;
}
const sub = () => document.querySelector('[data-sub]')?.textContent;
const line = (id) => document.querySelector(`[data-row="${id}"]`);
const states = () => [...document.querySelectorAll('[data-state]')].map((s) => s.textContent);

afterEach(cleanup);

describe('Health', () => {
  it('the summary line keeps its place in the header, before the read stamp and held while unread', async () => {
    open({ at: at(10, 7), rows: [...PASSING, DESK_OK] });
    const head = screen.getByRole('heading', { level: 1 }).parentElement;
    expect(sub()).toBe('');
    const held = head.children[1];
    await screen.findByText('All 8 checks pass · checked 10:07');
    expect(document.querySelector('[data-sub]')).toBe(held);
    expect(held.title).toBe('All 8 checks pass · checked 10:07');
    expect(held.nextElementSibling.className).toMatch(/^desk-resource-stamp /);
  });

  // Each answer in turn, a new one read for every page(rev); `gh` is a passing row under what changes.
  const inTurn = (answers) => {
    const get = checksOnly(async () => json({ at: at(10, 7), rows: answers.shift() }));
    return (rev) => <Health snapshot={{ at: at(10, 8), health: { rev } }} get={get} />;
  };

  it("DS-1851 when desk's own row says something else, the rows under it are drawn afresh with it, never moved", async () => {
    const gh = ok('gh', 'desk-skills');
    const stale = { ...DESK_OK, state: 'stale', text: "desk-skills' supervisor runs old desk code.", run: './install.sh' };
    const moving = { ...DESK_OK, state: 'moving', text: "desk-skills' merge driver runs old desk code.", since: at(9, 58) };
    const page = inTurn([[gh, stale], [gh, moving], [gh, { ...moving, since: null }], [gh, DESK_OK]]);
    const { rerender } = render(page('a'));
    await screen.findByText(/supervisor runs old/);
    let was = line('gh');
    for (const [rev, said] of [['b', 'since 09:58'], ['c', 'checked 10:05'], ['d', /^Desk c47f43ab/]]) {
      rerender(page(rev));
      await screen.findByText(said);
      expect([rev, was.isConnected]).toEqual([rev, false]);
      was = line('gh');
    }
    expect([...document.querySelectorAll('[data-row]')].map((r) => r.dataset.row)).toEqual(['gh', 'desk', 'headroom', 'desk-memory']);
  });

  it('DS-1851 a check still failing for another reason, or with another fix, draws the rows under it afresh; a digit moving on does not', async () => {
    const browser = { id: 'browser', name: 'browser', state: 'failed', why: 'No Chrome', runs: 3, since: at(9, 58), holds: 'holds every spawn', fix: null, run: 'npx playwright install' };
    const rows = (more, gb = 212) => [{ ...browser, ...more }, ok('disk', `${gb} GB free (floor 20 GB)`), DESK_OK];
    const page = inTurn([rows({}), rows({ runs: 4 }, 211), rows({ runs: 4, why: "Playwright can't start Chrome, which every spawn needs" }, 211), rows({ runs: 4, fix: 'Install it again' }, 211)]);
    const { rerender } = render(page('a'));
    await screen.findByText(/212 GB/);
    let was = line('disk');
    rerender(page('b'));
    await screen.findByText(/failing 4 passes/);
    expect(line('disk').textContent).toContain('211 GB');
    expect(line('disk')).toBe(was);
    for (const [rev, said] of [['c', /which every spawn needs/], ['d', 'Install it again']]) {
      rerender(page(rev));
      await screen.findByText(said);
      expect([rev, was.isConnected]).toEqual([rev, false]);
      was = line('disk');
    }
  });

  it('AC1 a failing check is the first row: why, how many passes, what it holds, and its fix to copy', async () => {
    const browser = { id: 'browser', name: 'browser', state: 'failed', why: "Playwright can't start Chrome", runs: 3, since: at(9, 58),
      holds: 'holds every spawn in desk-skills', fix: null, run: 'npx playwright install chromium', repos: ['desk-skills'] };
    open({ at: at(10, 7), rows: [browser, ...PASSING, DESK_OK] });
    await screen.findByText(/^1 check failing ·/);
    const rows =[...document.querySelectorAll('[data-row]')];
    expect(rows[0].getAttribute('data-row')).toBe('browser');
    expect(rows[0].textContent).toMatch(/^browserFailing/);
    expect(rows[0].querySelector('[data-line]').textContent).toBe("Playwright can't start Chrome · failing 3 passes · holds every spawn in desk-skills");
    expect(rows[0].querySelector('[data-run]').textContent).toBe('npx playwright install chromiumCopy');
    expect(document.querySelector('[data-incident]').textContent).toBe('1 check failingbrowser holds every spawn in desk-skills.');
    expect(screen.getByRole('button', { name: 'Copy npx playwright install chromium' })).toBeTruthy();
    expect(rows[0].textContent).toContain('since 09:58');
    expect(sub()).toBe('1 check failing · 8 pass · checked 10:07');
  });

  it('AC2 with all 8 checks passing at 10:07 it reads only that', async () => {
    open({ at: at(10, 7), rows: [...PASSING, DESK_OK] });
    await screen.findByText('All 8 checks pass · checked 10:07');
    expect(document.querySelector('[data-incident]')).toBeNull();
    expect(states()).toEqual([...Array(8).fill('Passing'), 'Unknown', 'Unknown']);
  });

  it('AC3 a merge driver on old desk code is the desk row, moving, with since', async () => {
    const desk = { id: 'desk', name: 'desk', state: 'moving', since: at(9, 58), at: at(10, 7),
      text: "studia-web's merge driver runs old desk code. It moves to the installed code when it next waits between loops." };
    open({ at: at(10, 7), rows: [...PASSING, desk] });
    await screen.findByText(/1 moving/);
    expect(line('desk').textContent).toBe("deskMovingstudia-web's merge driver runs old desk code. It moves to the installed code when it next waits between loops.since 09:58None needed");
  });

  it('AC4 main\'s failed check is the desk row, failing, with See the check ↗', async () => {
    const link = 'https://github.com/bigbenjoman/desk-skills/commit/3e91b0d2aa/checks';
    window.desk = { openExternal: vi.fn() };
    const desk = { id: 'desk', name: 'desk', state: 'failed', at: at(10, 7), link,
      text: "main's tests check failed on 3e91b0d2, so it wasn't installed. You stay on c47f43ab." };
    open({ at: at(10, 7), rows: [...PASSING, desk] });
    await screen.findByText(/1 check failing/);
    expect(line('desk').querySelector('[data-line]').textContent).toBe("main's tests check failed on 3e91b0d2, so it wasn't installed. You stay on c47f43ab.");
    expect(line('desk').textContent.startsWith('deskFailing')).toBe(true);
    screen.getByText('See the check ↗').click();
    expect(window.desk.openExternal).toHaveBeenCalledWith(link);
    delete window.desk;
  });

  it('a supervisor on old desk code is the desk row, Stale, with ./install.sh to copy', async () => {
    const desk = { id: 'desk', name: 'desk', state: 'stale', at: at(10, 7), run: 'cd ~/studia/desk-skills && ./install.sh',
      text: "desk-skills' supervisor runs old desk code. Run ./install.sh in desk-skills." };
    open({ at: at(10, 7), rows: [...PASSING, desk] });
    await screen.findByText(/1 to reinstall/);
    expect(line('desk').textContent.startsWith("deskStaledesk-skills' supervisor runs old desk code. Run ./install.sh in desk-skills.")).toBe(true);
    expect(screen.getByRole('button', { name: 'Copy cd ~/studia/desk-skills && ./install.sh' })).toBeTruthy();
    expect(sub()).toBe('1 to reinstall · 7 pass · checked 10:07');
  });

  it('reads again when the stream\'s health badge carries a new rev, the snapshot\'s time unchanged', async () => {
    const checks = vi.fn(async () => json({ at: at(10, 7), rows: [...PASSING, DESK_OK] }));
    const get = checksOnly(checks);
    const { rerender } = render(<Health snapshot={{ at: at(10, 8), health: { failing: 0, total: 8, rev: 'a' } }} get={get} />);
    await screen.findByText('All 8 checks pass · checked 10:07');
    rerender(<Health snapshot={{ at: at(10, 8), health: { failing: 0, total: 8, rev: 'a' } }} get={get} />);
    expect(checks).toHaveBeenCalledTimes(1);
    rerender(<Health snapshot={{ at: at(10, 8), health: { failing: 0, total: 8, rev: 'b' } }} get={get} />);
    await vi.waitFor(() => expect(checks).toHaveBeenCalledTimes(2));
  });

  it('says so when the server cannot read the checks', async () => {
    open({ error: { message: "Could not read desk's state; see the server log." } }, 500);
    // A dash and the inline error line, with Try again (DS-1732 AC6).
    expect((await screen.findByRole('alert')).textContent).toBe("Could not read desk's state; see the server log. Try again");
  });

  it('counts failing and moving apart from passing, and a state it does not know as unknown', () => {
    expect(healthLine({ at: null, rows: [{ state: 'failed' }, { state: 'failed' }, { state: 'moving' }, { state: 'ok' }] })).toBe('2 checks failing · 1 moving · 1 pass');
    expect(healthLine({ at: null, rows: [{ state: 'ok' }, { state: null }] })).toBe('1 unknown · 1 pass');
  });

  it('DS-1881 AC3: a partial answer labels each value it leaves out, and a check with no state is Unknown, never passing', async () => {
    open({ at: at(10, 7), rows: [{ id: 'browser', name: 'browser', state: 'failed' }, { id: 'codex', name: 'codex' }, ok('gh', undefined), DESK_OK] });
    await screen.findByText('1 check failing · 1 unknown · 2 pass · checked 10:07');
    expect(line('browser').querySelector('[data-line]').textContent).toBe('Reason not reported · run count not reported · what it holds is not reported');
    expect(states()).toEqual(['Failing', 'Unknown', 'Passing', 'Passing', 'Unknown', 'Unknown']);
    expect([line('codex'), line('gh')].map((r) => r.querySelector('[data-line]').textContent)).toEqual(['Not reported', 'Not reported']);
    expect(line('codex').textContent).toContain('The next pass checks it again');
    expect(line('browser').textContent).toContain('start time not reported');
    expect(line('browser').textContent).toContain('Not reported: see the evidence');
    expect(line('gh').textContent).toContain('None needed');
  });

  it('DS-1881: a failing desk row with no fix to offer never says none is needed', async () => {
    open({ at: at(10, 7), rows: [{ id: 'desk', name: 'desk', state: 'failed', at: at(10, 7), text: 'No install of desk is recorded on this computer. Run ./install.sh in the desk-skills checkout.' }] });
    await screen.findByText(/^No install of desk/);
    expect(line('desk').lastElementChild.textContent).toBe('Not reported: see the evidence');
  });

  it('DS-1881 AC3: focus on a row\'s control stays on it as the rows are drawn afresh', async () => {
    const gh = { id: 'gh', name: 'gh', state: 'failed', why: 'signed out', runs: 1, since: at(9, 0), holds: 'holds every spawn', repos: ['desk-skills', 'web'] };
    const answers = [[gh, DESK_OK], [{ id: 'jira', name: 'jira', state: 'failed', why: 'refused', runs: 1, since: at(9, 0), holds: 'holds nothing' }, gh, DESK_OK]];
    const get = checksOnly(async () => json({ at: at(10, 7), rows: answers.shift() }));
    const page = (rev) => <Health snapshot={{ at: at(10, 8), health: { rev } }} go={vi.fn()} routes={{ decisions: () => null }} get={get} />;
    const { rerender } = render(page('a'));
    const was = await screen.findByRole('button', { name: 'Review web decisions' });
    was.focus();
    rerender(page('b'));
    await screen.findByText('refused');
    expect(was.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Review web decisions' }));
  });

  it('DS-1881 AC3: a refresh the server does not answer keeps every row in place, and one it refuses shows the refusal instead', async () => {
    client.clear();
    let answer = async () => json({ at: at(10, 7), rows: [...PASSING, DESK_OK] });
    const page = (rev) => <Health snapshot={{ at: at(10, 8), health: { rev } }} get={() => answer()} />;
    const { rerender } = render(page('a'));
    await screen.findByText('All 8 checks pass · checked 10:07');
    const rows = [...document.querySelectorAll('[data-row]')];
    answer = async () => { throw new TypeError('Failed to fetch'); };
    rerender(page('b'));
    await screen.findByText(/did not answer/);
    expect([...document.querySelectorAll('[data-row]')]).toEqual(rows);
    expect(rows.every((r) => r.isConnected)).toBe(true);
    answer = async () => json({ error: { message: "Could not read desk's state; see the server log." } }, 500);
    rerender(page('c'));
    expect((await screen.findByRole('alert')).textContent).toBe("Could not read desk's state; see the server log. Try again");
    expect(document.querySelectorAll('[data-row]')).toHaveLength(0);
  });

  it('DS-1881 AC3: free memory comes from the snapshot, Unknown while it has none, and is no check the line counts', async () => {
    const get = async () => json({ at: at(10, 7), rows: [...PASSING, DESK_OK] });
    const page = (machine) => <Health snapshot={{ at: at(10, 8), machine }} get={get} />;
    const { rerender } = render(page({ running: 7, cap: 30, avail_gib: 27.5 }));
    await screen.findByText('All 8 checks pass · checked 10:07');
    expect(line('headroom').textContent).toContain('Host headroomMeasured27.5 GiB free · 7 workers · cap 30');
    const row = line('headroom');
    rerender(page({ avail_gib: 27.5 }));
    expect(row.textContent).toContain('27.5 GiB free · worker count unknown · cap unknown');
    rerender(page({ running: 7, cap: 30 }));
    expect(line('headroom')).toBe(row);
    expect(row.textContent).toContain('Host headroomUnknownNo recent memory reading');
  });

  it('DS-1881 AC2: a failing check opens the decisions of each repo it fails in, naming the check', async () => {
    const go = vi.fn();
    const rows = [{ id: 'gh', name: 'gh', state: 'failed', why: 'signed out', runs: 1, holds: 'holds every spawn in desk-skills, web', repos: ['desk-skills', 'web'] }, DESK_OK];
    render(<Health snapshot={{ at: at(10, 8) }} go={go} routes={{ decisions: () => null }} get={async () => json({ at: at(10, 7), rows })} />);
    (await screen.findByRole('button', { name: 'Review desk-skills decisions' })).click();
    screen.getByRole('button', { name: 'Review web decisions' }).click();
    expect(go.mock.calls).toEqual([['/decisions/desk-skills/gh'], ['/decisions/web/gh']]);
  });
});
