import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BEHAVIOURS, GROUPS } from '../../bin/behaviours.mjs';
import { BehaviourSection } from './behaviour.jsx';
import { Writes } from './connection.jsx';
import { client, KEPT_HEADER } from './resources.js';
import { sectionOf } from './settings.jsx';
import { json } from './test-server.js';

const VIEW = '/api/settings/behaviours';
const NAMES = ['web', 'api', 'docs', 'tools'];

// The server over `n` synthetic repos: every setting at its default except `values`, by setting and then by
// repo name (or `machine`). `refuse(name, slug)` gives desk's reason not to write one.
function desk(n = 4, values = {}) {
  const repos = Array.from({ length: n }, (_, i) => { const name = NAMES[i] ?? `sample-${String(i + 1).padStart(2, '0')}`; return { slug: `acme__${name}`, name }; });
  const view = { repos, groups: GROUPS, settings: BEHAVIOURS.map((r) => ({
    ...r, group: r.group ?? null, shadow: r.shadow ?? null, configRow: r.where === 'repo' ? '§3b A row' : null, value: values[r.name]?.machine ?? r.default,
    repos: r.where === 'repo' ? Object.fromEntries(repos.map((x) => [x.slug, values[r.name]?.[x.name] ?? r.default])) : null,
  })) };
  const d = { view, puts: [], refuse: () => null, hold: null };
  d.at = (name) => view.settings.find((s) => s.name === name);
  d.get = vi.fn(async (url, opts) => {
    if (url === VIEW) return json(structuredClone(view));
    const [, name, where] = /behaviours\/([a-z0-9-]+)\/(machine|repos)$/.exec(url);
    const { value, repos: slugs } = JSON.parse(opts.body);
    d.puts.push({ name, where, value, slugs });
    await d.hold;
    const s = d.at(name), results = [];
    for (const slug of where === 'machine' ? [null] : slugs) {
      const was = slug ? s.repos[slug] : s.value;
      if (slug && was === value) continue;
      const why = d.refuse(name, slug);
      if (!why) { if (slug) s.repos[slug] = value; else s.value = value; }
      results.push({ slug, was, ok: !why, said: why ?? 'saved' });
    }
    const failed = results.find((r) => !r.ok);
    return json({ results, view: structuredClone(view), ...(failed ? { error: { code: 'refused', message: failed.said } } : {}) }, failed ? 409 : 200);
  });
  return d;
}
const show = async (d, blocked = null) => {
  const page = (b) => <Writes.Provider value={b}><BehaviourSection get={d.get} /></Writes.Provider>;
  const r = render(page(blocked));
  await screen.findByText('Borrow idle worker slots');
  return { block: (b) => r.rerender(page(b)) };
};
const row = (name) => document.querySelector(`[data-setting="${name}"]`);
const rows = () => [...document.querySelectorAll('[data-setting]')].map((e) => e.dataset.setting);
const press = async (el) => { await act(async () => { fireEvent.click(el); }); };
const openRow = async (name) => { await press(within(row(name)).getByRole('button', { name: /^Details of/ })); return within(row(name).querySelector('[data-details]')); };
const everywhere = (name) => within(row(name)).getByRole('checkbox');
const summary = (name) => row(name).querySelector('[data-summary]').textContent;
const toast = () => document.querySelector('[data-toast]');
const find = (text) => fireEvent.change(screen.getByRole('searchbox', { name: 'Find a setting' }), { target: { value: text } });
const HALF = { 'slot-candidates': { web: 'on', api: 'on' } };

beforeEach(() => { client.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Settings · Behaviour', () => {
  it('is a section of Settings', () => { expect(sectionOf('/settings/behaviour')).toEqual({ id: 'behaviour' }); });

  it('AC1 lists every registry row, repo settings then machine ones in their groups, with its words and value', async () => {
    await show(desk(4, { 'job-tokens': { machine: 'on' } }));
    expect(rows().sort()).toEqual(BEHAVIOURS.map((r) => r.name).sort());
    const inRepos = within(screen.getByRole('region', { name: 'In your repos' })), here = within(screen.getByRole('region', { name: 'On this computer' }));
    expect(here.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([...GROUPS]);
    for (const r of BEHAVIOURS) {
      const at = r.where === 'repo' ? inRepos : within(here.getByRole('group', { name: r.group }));
      expect(at.getByText(r.label)).toBeTruthy();
      expect(within(row(r.name)).getByText(r.short)).toBeTruthy();
      expect(row(r.name).querySelector('[aria-checked]').getAttribute('aria-checked')).toBe(String(r.name === 'job-tokens' || r.default === 'on'));
    }
  });

  it('AC2 a machine switch saves in the machine profile, shows on, and says Saved for 2 seconds', async () => {
    const d = desk();
    await show(d);
    vi.useFakeTimers();
    const sw = within(row('job-tokens')).getByRole('switch', { name: 'One job token per test suite' });
    await press(sw);
    expect(d.puts).toEqual([{ name: 'job-tokens', where: 'machine', value: 'on', slugs: undefined }]);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(within(row('job-tokens')).getByRole('status').textContent).toBe('✓Saved');
    await act(async () => { vi.advanceTimersByTime(1999); });
    expect(within(row('job-tokens')).queryByRole('status')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(within(row('job-tokens')).queryByRole('status')).toBeNull();
  });

  it('shows the new value while the write runs', async () => {
    const d = desk();
    let go;
    d.hold = new Promise((ok) => { go = ok; });
    await show(d);
    const sw = within(row('job-tokens')).getByRole('switch');
    await press(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(within(row('job-tokens')).queryByRole('status')).toBeNull();
    await press(sw); // asked again before the first is done: it follows it
    await act(async () => { go(); });
    await waitFor(() => expect(d.puts.map((p) => p.value)).toEqual(['on', 'off']));
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
  });

  it('says Saving… beside a change still running after a second', async () => {
    const d = desk();
    let go;
    d.hold = new Promise((ok) => { go = ok; });
    await show(d);
    vi.useFakeTimers();
    await press(everywhere('slot-candidates'));
    await act(async () => { vi.advanceTimersByTime(999); });
    expect(within(row('slot-candidates')).queryByRole('status')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(within(row('slot-candidates')).getByRole('status').textContent).toBe('Saving…');
    await act(async () => { go(); });
    expect(within(row('slot-candidates')).queryByRole('status')).toBeNull();
    expect(toast().textContent).toContain('is on in all 4 repos.');
  });

  it('AC3 a setting on in 2 of 4 repos is half-way and announced as mixed', async () => {
    await show(desk(4, HALF));
    expect(everywhere('slot-candidates').getAttribute('aria-checked')).toBe('mixed');
    expect(summary('slot-candidates')).toBe('On in 2 of 4');
  });

  it('AC4 AC6 turns it on in every repo that read off, says so, and Undo gives each of those its value back', async () => {
    const d = desk(4, HALF);
    await show(d);
    await press(everywhere('slot-candidates'));
    expect(d.at('slot-candidates').repos).toEqual({ acme__web: 'on', acme__api: 'on', acme__docs: 'on', acme__tools: 'on' });
    expect(toast().textContent).toContain('Suggest tickets for a free slot is on in all 4 repos.');
    expect(summary('slot-candidates')).toBe('On in all 4');
    await press(within(toast()).getByRole('button', { name: 'Undo' }));
    expect(d.puts.at(-1)).toEqual({ name: 'slot-candidates', where: 'repos', value: 'off', slugs: ['acme__docs', 'acme__tools'] });
    expect(summary('slot-candidates')).toBe('On in 2 of 4');
    expect(toast()).toBeNull();
  });

  it('AC5 turns one that is on everywhere off in every repo, with Undo', async () => {
    const d = desk();
    await show(d);
    await press(everywhere('fix-try-wake'));
    expect(Object.values(d.at('fix-try-wake').repos)).toEqual(['off', 'off', 'off', 'off']);
    expect(toast().textContent).toContain('Start fix tries at once is off in all 4 repos.');
    expect(within(toast()).getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(summary('fix-try-wake')).toBe('Off in all 4');
  });

  it('AC7 one repo\'s switch in the open row changes that repo alone, and the count follows', async () => {
    const d = desk(4, HALF);
    await show(d);
    const details = await openRow('slot-candidates');
    await press(details.getByRole('switch', { name: 'Suggest tickets for a free slot in docs' }));
    expect(d.puts).toEqual([{ name: 'slot-candidates', where: 'repos', value: 'on', slugs: ['acme__docs'] }]);
    expect(summary('slot-candidates')).toBe('On in 3 of 4');
  });

  it('AC8 with Show set to one repo, the switch is that repo\'s, on or off', async () => {
    const d = desk(4, HALF);
    await show(d);
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'acme__docs' } });
    const sw = within(row('slot-candidates')).getByRole('switch', { name: 'Suggest tickets for a free slot in docs' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await press(sw);
    expect(d.puts).toEqual([{ name: 'slot-candidates', where: 'repos', value: 'on', slugs: ['acme__docs'] }]);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(within(row('slot-candidates')).getByRole('status').textContent).toBe('✓Saved in docs');
  });

  it('AC9 AC10 a press on any part of the row but its switch opens its details and changes nothing', async () => {
    const d = desk(4, HALF);
    await show(d);
    for (const name of ['slot-candidates', 'job-tokens']) {
      const { label, short } = BEHAVIOURS.find((r) => r.name === name);
      const arrow = within(row(name)).getByRole('button', { name: `Details of ${label}` });
      expect(arrow.tagName).toBe('BUTTON'); // Enter on it is a click
      for (const part of [within(row(name)).getByText(label), within(row(name)).getByText(short), row(name).querySelector('[data-row-head]'), arrow]) {
        await press(part);
        expect(arrow.getAttribute('aria-expanded')).toBe('true');
        await press(part);
        expect(arrow.getAttribute('aria-expanded')).toBe('false');
      }
    }
    expect(d.puts).toEqual([]);
    await press(everywhere('slot-candidates'));
    expect(row('slot-candidates').querySelector('[data-details]')).toBeNull();
  });

  it('AC11 the switch for repos that leave it unset is the machine profile\'s', async () => {
    const d = desk(4, HALF);
    await show(d);
    const details = await openRow('slot-candidates');
    await press(details.getByRole('switch', { name: 'Suggest tickets for a free slot, for repos that leave it unset' }));
    expect(d.puts).toEqual([{ name: 'slot-candidates', where: 'machine', value: 'on', slugs: undefined }]);
  });

  it('AC12 the setting that takes shadow offers it, and says it only logs', async () => {
    const d = desk();
    await show(d);
    const details = await openRow('lock-exit-resume');
    await press(details.getByRole('radio', { name: 'Shadow' }));
    expect(d.at('lock-exit-resume').value).toBe('shadow');
    expect(within(row('lock-exit-resume')).getByText('Shadow: only logs where it would park a worker.')).toBeTruthy();
    expect(details.getByRole('radio', { name: 'Shadow' }).getAttribute('aria-checked')).toBe('true');
    expect((await openRow('job-tokens')).queryByRole('radio')).toBeNull();
  });

  it('AC13 a refused write leaves the stored value, says so, and keeps desk\'s reason', async () => {
    const d = desk(4, HALF);
    d.refuse = () => 'the profile is locked';
    await show(d);
    const alert = (name) => within(row(name)).getByRole('alert');
    await press(within(row('job-tokens')).getByRole('switch'));
    expect(alert('job-tokens').textContent).toBe("✕ Not saved. It's still off. Try again.");
    expect(alert('job-tokens').title).toBe('the profile is locked');
    expect(within(row('job-tokens')).getByRole('switch').getAttribute('aria-checked')).toBe('false');
    const details = await openRow('slot-candidates');
    await press(details.getByRole('switch', { name: 'Suggest tickets for a free slot in web' }));
    expect(alert('slot-candidates').textContent).toBe("✕ Not saved. It's still on in web. Try again.");
    await press(everywhere('slot-candidates'));
    expect(alert('slot-candidates').textContent).toBe("✕ Not saved. It's still on in 2 of 4. Try again.");
    expect(toast()).toBeNull();
  });

  it('AC13 so does one the server never answers', async () => {
    const d = desk();
    await show(d);
    d.get.mockImplementation(async () => { throw new Error('gone'); });
    await press(within(row('job-tokens')).getByRole('switch'));
    expect(within(row('job-tokens')).getByRole('alert').textContent).toBe("✕ Not saved. It's still off. Try again.");
  });

  it('AC13 a refusal is said on its own row, whatever is changed while it waits or after it', async () => {
    const d = desk(4, HALF);
    d.refuse = (name, slug) => (name === 'job-tokens' || slug === 'acme__web' ? 'locked' : null);
    let go;
    d.hold = new Promise((ok) => { go = ok; });
    await show(d);
    const details = await openRow('slot-candidates');
    await press(within(row('job-tokens')).getByRole('switch'));
    await press(details.getByRole('switch', { name: 'Suggest tickets for a free slot in web' }));
    await press(details.getByRole('switch', { name: 'Suggest tickets for a free slot in docs' }));
    await press(within(row('light-express-lane')).getByRole('switch'));
    await press(everywhere('fix-try-wake'));
    await act(async () => { go(); });
    await waitFor(() => expect(d.puts).toHaveLength(5));
    await waitFor(() => expect(toast()).toBeTruthy());
    expect(within(row('job-tokens')).getByRole('alert').textContent).toBe("✕ Not saved. It's still off. Try again.");
    expect(within(row('slot-candidates')).getByRole('alert').textContent).toBe("✕ Not saved. It's still on in web. Try again.");
    // The setting's next change takes its message away.
    d.refuse = () => null;
    await press(everywhere('slot-candidates'));
    expect(within(row('slot-candidates')).queryByRole('alert')).toBeNull();
    await press(within(row('job-tokens')).getByRole('switch'));
    expect(within(row('job-tokens')).queryByRole('alert')).toBeNull();
  });

  it('AC14 one setting\'s failure is shown again once another\'s message is gone', async () => {
    const d = desk();
    d.refuse = (name, slug) => (name === 'slot-candidates' && slug === 'acme__docs' ? 'locked' : null);
    await show(d);
    await press(everywhere('slot-candidates'));
    await press(everywhere('fix-try-wake'));
    expect(toast().textContent).toContain('Start fix tries at once is off in all 4 repos.');
    await press(within(toast()).getByRole('button', { name: 'Dismiss' }));
    expect(toast().textContent).toContain('Saved in 3 of 4 repos. Not saved in docs.');
    // A repo turned off by itself before Try again is not counted as on.
    const details = await openRow('slot-candidates');
    await press(details.getByRole('switch', { name: 'Suggest tickets for a free slot in web' }));
    d.refuse = () => null;
    await press(within(toast()).getByRole('button', { name: 'Try again' }));
    expect(toast().textContent).toContain('Suggest tickets for a free slot is on in 3 of 4 repos.');
    expect(summary('slot-candidates')).toBe('On in 3 of 4');
  });

  it('a repo whose config can\'t be read is neither on nor off, and the rest can still be turned off', async () => {
    const d = desk(4, { 'slot-candidates': { web: 'on', api: 'on', docs: 'on' } });
    d.at('slot-candidates').repos.acme__tools = null;
    d.at('admit-candidates').repos.acme__tools = null;
    d.refuse = (_, slug) => (slug === 'acme__tools' ? 'unreadable' : null);
    await show(d);
    expect([summary('slot-candidates'), summary('admit-candidates')]).toEqual(['On in 3 of 4, 1 unread', 'Off in 3 of 4, 1 unread']);
    const details = await openRow('slot-candidates');
    const tools = details.getByRole('switch', { name: 'Suggest tickets for a free slot in tools' });
    expect([tools.getAttribute('aria-disabled'), tools.title]).toEqual(['true', "Desk can't read this repo's config"]);
    await press(everywhere('slot-candidates'));
    expect(d.at('slot-candidates').repos).toEqual({ acme__web: 'off', acme__api: 'off', acme__docs: 'off', acme__tools: null });
    expect(toast().textContent).toContain('Saved in 3 of 4 repos. Not saved in tools.');
  });

  it('AC14 a change that saves in 22 of 24 names the 2, and Try again is for those alone', async () => {
    const d = desk(24);
    const locked = new Set(['acme__docs', 'acme__sample-07']);
    d.refuse = (_, slug) => (locked.has(slug) ? 'locked' : null);
    await show(d);
    await press(everywhere('slot-candidates'));
    expect(toast().textContent).toContain('Saved in 22 of 24 repos. Not saved in docs and sample-07.');
    expect(within(toast()).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(summary('slot-candidates')).toBe('On in 22 of 24');
    locked.clear();
    await press(within(toast()).getByRole('button', { name: 'Try again' }));
    expect(d.puts.at(-1).slugs).toEqual(['acme__docs', 'acme__sample-07']);
    expect(toast().textContent).toContain('Suggest tickets for a free slot is on in all 24 repos.');
    // Undo is still for the whole change, both tries of it.
    await press(within(toast()).getByRole('button', { name: 'Undo' }));
    expect(d.puts.at(-1).slugs).toHaveLength(24);
    expect(summary('slot-candidates')).toBe('Off in all 24');
  });

  it('AC15 finds a setting by its label, its short description or its id', async () => {
    await show(desk());
    for (const [text, want] of [['express lane', 'light-express-lane'], ['page cache', 'vmmem-reclaim'], ['SHADOW-review', 'shadow-review']]) {
      find(text);
      expect(rows()).toEqual([want]);
    }
  });

  it('AC16 says what matched nothing, and Show all settings clears it', async () => {
    await show(desk());
    find('webhook');
    expect(screen.getByText('No setting matches "webhook".')).toBeTruthy();
    expect(rows()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Show all settings' }));
    expect(rows()).toHaveLength(BEHAVIOURS.length);
  });

  it('AC17 filters by On, Off and Changed', async () => {
    await show(desk(4, { ...HALF, 'fix-try-wake': { docs: 'off' }, 'job-tokens': { machine: 'on' } }));
    const pick = (name) => fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name }));
    pick('Changed');
    expect(rows().sort()).toEqual(['fix-try-wake', 'job-tokens', 'slot-candidates']);
    pick('On');
    expect(rows().sort()).toEqual(['cloud-auto-mode', 'conflict-carry', 'fix-shared-cause', 'fix-try-wake', 'gap-places', 'job-tokens', 'shadow-review', 'slot-candidates']);
    pick('Off');
    expect(rows()).toContain('slot-candidates');
    expect(rows()).not.toContain('job-tokens');
  });

  it('AC17 a refused change leaves its setting out of a filter its value does not match', async () => {
    const d = desk();
    d.refuse = () => 'locked';
    await show(d);
    await press(within(row('job-tokens')).getByRole('switch'));
    expect(within(row('job-tokens')).getByRole('alert')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Show' })).getByRole('radio', { name: 'Changed' }));
    expect(rows()).toEqual([]);
  });

  it('AC18 offers Find a repo over more than 8 repos', async () => {
    await show(desk(9));
    const details = await openRow('slot-candidates');
    const list = details.getByRole('group', { name: 'Repos' });
    fireEvent.change(details.getByRole('searchbox', { name: 'Find a repo' }), { target: { value: 'doc' } });
    expect(within(list).getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual(['Suggest tickets for a free slot in docs']);
    fireEvent.change(details.getByRole('searchbox', { name: 'Find a repo' }), { target: { value: 'zzz' } });
    expect(details.getByText('No repo matches.')).toBeTruthy();
    cleanup(); client.clear();
    await show(desk(8));
    expect((await openRow('slot-candidates')).queryByRole('searchbox')).toBeNull();
  });

  it('AC19 with the server down, every switch keeps its value and takes no change', async () => {
    const d = desk(4, HALF);
    const { block } = await show(d);
    await openRow('slot-candidates');
    await openRow('lock-exit-resume');
    const state = () => [...document.querySelectorAll('[data-setting] [aria-checked]')];
    const was = state().map((e) => e.getAttribute('aria-checked'));
    block("Can't change anything until the server is back.");
    expect(state().map((e) => e.getAttribute('aria-checked'))).toEqual(was);
    expect(state().every((e) => e.getAttribute('aria-disabled') === 'true' && e.title === "Desk's server isn't answering")).toBe(true);
    for (const e of state()) await press(e);
    expect(d.puts).toEqual([]);
  });

  it('AC19 a value written before the server went is still shown each time the page is opened without it', async () => {
    const d = desk();
    const { get } = d;
    // The window's fetch, which answers a read the server did not with its copy of the last one (App.jsx useKeptReads).
    let copy = null, down = false;
    d.get = async (url, opts) => {
      if (down) return new Response(copy.body, { status: 200, headers: { [KEPT_HEADER]: String(copy.at) } });
      const r = await get(url, opts);
      if (!opts) copy = { body: JSON.stringify(d.view), at: Date.now() };
      return r;
    };
    await show(d);
    await press(within(row('job-tokens')).getByRole('switch'));
    down = true;
    for (let i = 0; i < 3; i++) {
      cleanup();
      await show(d, 'down');
      await act(async () => {});
      expect(within(row('job-tokens')).getByRole('switch').getAttribute('aria-checked')).toBe('true');
    }
  });

  it('AC21 reads the settings again each time it is opened', async () => {
    const d = desk();
    await show(d);
    cleanup();
    d.at('job-tokens').value = 'on';
    await show(d);
    await waitFor(() => expect(within(row('job-tokens')).getByRole('switch').getAttribute('aria-checked')).toBe('true'));
  });

  it('with one repo, a repo setting has that repo\'s plain switch and no Show', async () => {
    await show(desk(1));
    expect(screen.queryByRole('combobox', { name: 'Show' })).toBeNull();
    expect(within(row('slot-candidates')).getByRole('switch', { name: 'Suggest tickets for a free slot in web' })).toBeTruthy();
  });

  it('says the server didn\'t answer when nothing was ever read, and holds its place while it is asked', async () => {
    let fail;
    render(<BehaviourSection get={() => new Promise((_, no) => { fail = no; })} />);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    await act(async () => { fail(new Error('gone')); });
    expect(await screen.findByText(/Desk's server didn't answer\./)).toBeTruthy();
  });
});
