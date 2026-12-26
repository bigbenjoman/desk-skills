import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FallbackOrder, FallbackVerdict } from './fallback-order.jsx';
import { fallbackChain } from './pass.fixture.js';
import { Usage } from './usage.jsx';

// DS-1724 boards 1 to 3 on the Subscriptions tab, from fixtures shaped as the contract gives them:
// the snapshot's fallback_chain and repos[].codes_on, and PUT /api/fallback.
const NOW = new Date(2026, 11, 16, 10, 0).getTime();
const FRI = new Date(2026, 11, 18, 9, 0).getTime();
const AT2 = new Date(2026, 11, 16, 14, 0).getTime();
const AT4 = new Date(2026, 11, 16, 16, 30).getTime();
const WIN = (pct, resets_at) => ({ pct, resets_at, status: null });
const row = (n, kind, name, more = {}) => ({ n, kind, name, account: `${name}@studia.example`, plan: null, model: null, coding: null, reviews: null, coding_repos: [], reviews_repos: [],
  rule: 'unused', unusable: null, reading: { five_hour: null, seven_day: null, monthly: null, none: [] }, workers: null, limit: null, plan_label: kind, model_label: 'n/a', ...more });
const rows = (more = {}) => [
  row(1, 'claude', 'login-7', { plan_label: 'Claude Max', coding: 'default', reading: { five_hour: WIN(41, AT2), seven_day: WIN(78, FRI), monthly: null, none: [] }, ...more.claude }),
  row(4, 'codex', 'login-3', { plan_label: 'Codex Plus', reviews: 'default', reading: { five_hour: WIN(8, AT2), seven_day: WIN(12, FRI), monthly: null, none: [] }, ...more.codex }),
  row(6, 'opencode-go', 'opencode-go', { plan_label: 'Go Plus', model_label: 'kimi-k3.1-pro', reading: { five_hour: WIN(0, AT4), seven_day: WIN(40, FRI), monthly: null, none: [] }, ...more.go }),
];
const repos = () => [
  { slug: 'studia__desk-skills', coding: 1, coding_pinned: false, reviews: 4, reviews_pinned: false, same_reviewer: false },
  { slug: 'studia__studia-web', coding: 4, coding_pinned: true, reviews: 4, reviews_pinned: false, same_reviewer: true },
];
const CHAIN = fallbackChain;
const snapshot = (chain) => ({ at: new Date(NOW).toISOString(), rev: 1, repos: [{ slug: 'studia__desk-skills', name: 'desk-skills', codes_on: 'claude' }, { slug: 'studia__studia-web', name: 'studia-web', codes_on: 'codex' }],
  subscriptions: { claude: [], codex: [], repos: [], waiting: [] }, fallback_chain: chain });
const jsonOf = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// A server holding the chain: PUT /api/fallback applies { on, order } and answers the chain, or `refuse`'s text with 400.
function serve({ chain = CHAIN(), apiRows = rows(), refuse = null } = {}) {
  const calls = [];
  let now = chain;
  const get = vi.fn(async (url, init) => {
    if (url === '/api/subscriptions') return jsonOf({ file: '~/.config/desk/subscriptions.md', exists: true, errors: [], subscriptions: apiRows, repos: repos(), bench: 'bench' });
    if (url === '/api/fallback' && init?.method === 'PUT') {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (refuse) return jsonOf({ error: { code: 'refused', message: refuse } }, 400);
      now = { ...now, ...body, vendors: (body.order ?? now.order).map((v) => ({ vendor: v, label: v, usable: true, why: null })) };
      return jsonOf({ fallback_chain: now });
    }
    return Promise.reject(new Error(`no ${url} in these tests`));
  });
  return { get, calls };
}
const tab = async (s, chain = CHAIN()) => {
  window.innerWidth = 1440;
  const page = render(<Usage snapshot={snapshot(chain)} path="/usage/subscriptions" get={s.get} />);
  await screen.findByRole('heading', { name: 'When Claude is full' });
  return page;
};
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
// An element's text nodes one space apart, as the row reads.
const words = (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const out = []; while (w.nextNode()) out.push(w.currentNode.textContent); return out.join(' ').replace(/\s+/g, ' ').trim(); };
const order = () => [...document.querySelectorAll('[data-fallback-row]')].map((li) => li.getAttribute('data-fallback-row'));
const toast = () => document.querySelector('[data-toast]');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('When Claude is full (board 1)', () => {
  it('lists Claude fixed first, then the order with Use and arrows, then the wait row', async () => {
    await tab(serve());
    expect(order()).toEqual(['claude', 'go', 'codex']);
    const claude = document.querySelector('[data-fallback-row="claude"]');
    expect(words(claude)).toBe('1 #1 Claude Max The coding default. Always first. 7 day 78% · resets Fri 09:00 Fixed');
    const go = document.querySelector('[data-fallback-row="go"]');
    expect(words(go)).toContain('2 #6 OpenCode Go · kimi-k3.1-pro Codes, commits and pushes as Claude does. 5 hour 0% · 7 day 40%');
    expect(words(document.querySelector('[data-fallback-row="codex"]'))).toContain('3 #4 Codex Plus Edits only: desk commits and opens the PR. 5 hour 8% · 7 day 12%');
    expect(screen.getByRole('button', { name: 'Move #6 OpenCode Go · kimi-k3.1-pro up' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Move #4 Codex Plus down' }).disabled).toBe(true);
    expect(screen.getByText('All full: work waits for the first one in use to reset.').previousElementSibling.textContent).toBe('4');
    expect(screen.getByRole('switch', { name: 'Fall back when Claude is full' }).getAttribute('aria-checked')).toBe('true');
  });

  it('the switch writes on: false through PUT /api/fallback, shows the off note, and Undo turns it back on', async () => {
    const s = serve();
    await tab(s);
    fireEvent.click(screen.getByRole('switch', { name: 'Fall back when Claude is full' }));
    await vi.waitFor(() => expect(document.querySelector('[data-fallback-off]')).toBeTruthy());
    expect(s.calls).toEqual([{ on: false }]);
    expect(text(toast())).toContain('Fall back is off. When Claude is full, its repos wait for the reset.');
    fireEvent.click(within(toast()).getByRole('button', { name: 'Undo' }));
    await vi.waitFor(() => expect(s.calls).toEqual([{ on: false }, { on: true }]));
    await vi.waitFor(() => expect(document.querySelector('[data-fallback-list]')).toBeTruthy());
  });

  it('the down arrow writes the new order, and Undo writes the old one back', async () => {
    const s = serve();
    await tab(s);
    fireEvent.click(screen.getByRole('button', { name: 'Move #6 OpenCode Go · kimi-k3.1-pro down' }));
    await vi.waitFor(() => expect(order()).toEqual(['claude', 'codex', 'go']));
    expect(s.calls).toEqual([{ order: ['codex', 'go'] }]);
    expect(text(toast())).toContain('OpenCode Go moved down. The order is Claude, then Codex, then OpenCode Go.');
    fireEvent.click(within(toast()).getByRole('button', { name: 'Undo' }));
    await vi.waitFor(() => expect(s.calls[1]).toEqual({ order: ['go', 'codex'] }));
  });

  it('unticking Use takes a vendor out of the order, and ticking it adds it back last', async () => {
    const s = serve();
    await tab(s);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use #6 OpenCode Go · kimi-k3.1-pro' }));
    await vi.waitFor(() => expect(s.calls).toEqual([{ order: ['codex'] }]));
    await vi.waitFor(() => expect(order()).toEqual(['claude', 'codex', 'go']));
    expect(text(toast())).toContain("desk won't fall back to OpenCode Go. The order is Claude, then Codex.");
    expect(screen.getByRole('checkbox', { name: 'Use #6 OpenCode Go · kimi-k3.1-pro' }).checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Move #6 OpenCode Go · kimi-k3.1-pro up' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use #6 OpenCode Go · kimi-k3.1-pro' }));
    await vi.waitFor(() => expect(s.calls[1]).toEqual({ order: ['codex', 'go'] }));
  });

  it('one write at a time: a change made while one is saving sends nothing', async () => {
    const s = serve();
    const take = s.get.getMockImplementation();
    let release;
    s.get.mockImplementation((url, init) => (url === '/api/fallback' ? new Promise((done) => { release = () => done(take(url, init)); }) : take(url, init)));
    await tab(s);
    fireEvent.click(screen.getByRole('button', { name: 'Move #6 OpenCode Go · kimi-k3.1-pro down' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use #4 Codex Plus' }));
    expect(s.get.mock.calls.filter(([u]) => u === '/api/fallback').length).toBe(1);
    release();
    await vi.waitFor(() => expect(order()).toEqual(['claude', 'codex', 'go']));
  });

  it("a refusal shows desk's own text and changes nothing", async () => {
    const s = serve({ refuse: 'a worker cannot change the fallback order' });
    await tab(s);
    fireEvent.click(screen.getByRole('switch', { name: 'Fall back when Claude is full' }));
    await vi.waitFor(() => expect(toast()).toBeTruthy());
    expect(text(toast())).toContain("Couldn't change the fallback order: a worker cannot change the fallback order");
    expect(within(toast()).queryByRole('button', { name: 'Undo' })).toBe(null);
    expect(document.querySelector('[data-fallback-list]')).toBeTruthy();
  });

  it('a vendor desk has not checked yet reads as usable, with a quiet note on when it is checked', async () => {
    await tab(serve(), CHAIN({ vendors: [{ vendor: 'go', label: 'OpenCode Go', usable: true, why: null },
      { vendor: 'codex', label: 'Codex', usable: true, checked: false, why: 'not checked yet: desk checks Codex sign-in when Claude is full' }] }));
    expect(document.querySelector('[data-fallback-row="codex"] [data-unchecked]').textContent).toBe('Sign-in is checked when Claude is full.');
    expect(document.querySelector('[data-fallback-row="codex"] [data-skip]')).toBe(null);
    expect(screen.getByRole('checkbox', { name: 'Use #4 Codex Plus' }).checked).toBe(true);
  });

  it('DS-1851 a vendor row keeps the place of its last line while it has nothing to say, so being skipped moves no row under it', async () => {
    await tab(serve(), CHAIN({ vendors: [{ vendor: 'go', label: 'OpenCode Go', usable: false, why: 'its key file is missing' }, { vendor: 'codex', label: 'Codex', usable: true, why: null }] }));
    const [go, codex] = ['go', 'codex'].map((v) => document.querySelector(`[data-fallback-row="${v}"]`).children[1].lastElementChild);
    expect(text(go)).toBe('Skipped for now: its key file is missing');
    expect(go.title).toBe(text(go));
    expect(text(codex)).toBe('');
    expect(codex.className).toBe(go.className);
    expect(go.className).toContain('h-5 truncate');
  });

  it('with the order off, the rows give way to the off note', async () => {
    await tab(serve(), CHAIN({ on: false }));
    expect(document.querySelector('[data-fallback-list]')).toBe(null);
    expect(text(document.querySelector('[data-fallback-off]'))).toBe('Off. When Claude is full, its repos wait for the reset. Turn this on to keep coding on OpenCode Go or Codex meanwhile.');
  });

  it('a server with no fallback_chain draws no section', async () => {
    window.innerWidth = 1440;
    render(<Usage snapshot={snapshot(undefined)} path="/usage/subscriptions" get={serve().get} />);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(screen.queryByRole('heading', { name: 'When Claude is full' })).toBe(null);
  });
});

describe('the chain coming and going (DS-1724 hotfix)', () => {
  it('re-renders through chain null, set and null again without breaking the hook order', () => {
    const props = { rows: rows(), now: NOW, get: serve().get, say: () => {}, onChain: () => {} };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { rerender } = render(<FallbackOrder {...props} chain={null} />);
      expect(document.querySelector('[data-fallback-order]')).toBe(null);
      rerender(<FallbackOrder {...props} chain={CHAIN()} />);
      expect(order()).toEqual(['claude', 'go', 'codex']);
      rerender(<FallbackOrder {...props} chain={null} />);
      expect(document.querySelector('[data-fallback-order]')).toBe(null);
      rerender(<FallbackOrder {...props} chain={CHAIN()} />);
      expect(order()).toEqual(['claude', 'go', 'codex']);
      expect(errors.mock.calls.filter((c) => /hook/i.test(String(c[0])))).toEqual([]);
    } finally { errors.mockRestore(); }
  });

  it('an unticked Codex names the login the chain picked, not the first one listed', async () => {
    const two = [...rows().filter((r) => r.kind !== 'codex'),
      row(4, 'codex', 'login-3', { plan_label: 'Codex Plus', rule: 'standby' }),
      row(5, 'codex', 'login-5', { plan_label: 'Codex Pro', rule: 'in rotation' })];
    const chain = CHAIN({ order: ['go'], vendors: [{ vendor: 'go', label: 'OpenCode Go', usable: true, why: null, subscription: { n: 6, name: 'opencode-go' } }],
      unused: [{ vendor: 'codex', label: 'Codex', subscription: { n: 5, name: 'login-5' } }] });
    await tab(serve({ apiRows: two, chain }), chain);
    expect(screen.getByRole('checkbox', { name: 'Use #5 Codex Pro' }).checked).toBe(false);
    expect(screen.queryByRole('checkbox', { name: 'Use #4 Codex Plus' })).toBe(null);
  });
});

describe('Claude at its limit (boards 2 and 3)', () => {
  const limited = rows({ claude: { limit: { type: 'seven_day', at: FRI } }, go: { workers: { local: 2, cloud: 0 } } });

  it('the verdict card names where new coding work went, the chain and what waits for Claude', async () => {
    await tab(serve({ apiRows: limited }), CHAIN({ state: { active: 'go', claude_back_at: new Date(FRI).toISOString() } }));
    const card = document.querySelector('[data-verdict="active"]');
    expect(within(card).getByRole('heading').textContent).toBe('#1 Claude Max has used its 7-day allowance. New coding work is on #6 OpenCode Go · kimi-k3.1-pro until Fri 09:00.');
    expect([...card.querySelectorAll('li:not([aria-hidden])')].map(text)).toEqual(['1 Claude · full', '2 OpenCode Go · in use · 7 day 40%', '3 Codex · next if OpenCode Go fills']);
    expect(text(card.querySelector('[data-verdict-note]'))).toBe('2 workers running on OpenCode Go. Commits, reviews and resumes wait for Claude.');
    expect(document.querySelector('[data-limit-banner]')).toBe(null);
  });

  it('DS-1851 the title keeps two lines and the note three, whole in their tooltips, why a vendor was skipped last', () => {
    const chain = CHAIN({ order: ['codex', 'go'], state: { active: 'go', claude_back_at: new Date(FRI).toISOString(), skipped: [{ vendor: 'codex', why: 'signed out' }] } });
    render(<FallbackVerdict chain={chain} now={NOW} onOrder={() => {}} rows={limited} />);
    const [title, note] = [screen.getByRole('heading'), document.querySelector('[data-verdict-note]')];
    expect(title.className).toContain('line-clamp-2 h-[2lh]');
    expect(note.className).toContain('line-clamp-3 h-[3lh]');
    expect([title.title, note.title]).toEqual([title.textContent, note.textContent]);
    expect(note.textContent).toBe('2 workers running on OpenCode Go. Commits, reviews and resumes wait for Claude. If OpenCode Go fills too, new work waits for the first reset. Codex was skipped: signed out.');
  });

  it('DS-1851 a chip that says something new draws every chip afresh, as each starts where the one before it ends', () => {
    const chain = CHAIN({ state: { active: 'go', claude_back_at: new Date(FRI).toISOString() } });
    const card = (pct) => <FallbackVerdict chain={chain} now={NOW} onOrder={() => {}} rows={rows({ go: { reading: { five_hour: null, seven_day: WIN(pct, FRI), monthly: null, none: [] } } })} />;
    const chip = (v) => document.querySelector(`[data-chip="${v}"]`);
    const { rerender } = render(card(9));
    const codex = chip('codex');
    rerender(card(9));
    expect(chip('codex')).toBe(codex);
    rerender(card(10));
    expect(chip('go').textContent).toBe('2 OpenCode Go · in use · 7 day 10%');
    expect(codex.isConnected).toBe(false);
  });

  it('the repos table says a Claude repo codes on the fallback until Claude resets, and a pinned one stays', async () => {
    await tab(serve({ apiRows: limited }), CHAIN({ state: { active: 'go', claude_back_at: new Date(FRI).toISOString() } }));
    await vi.waitFor(() => expect(document.querySelector('[data-repo-row="desk-skills"] [data-codes-on]')).toBeTruthy());
    expect(text(document.querySelector('[data-repo-row="desk-skills"] [data-codes-on]'))).toBe('Fallback: #6 OpenCode Go until Fri 09:00, then #1 Claude Max');
    expect(text(document.querySelector('[data-repo-row="studia-web"] [data-codes-on]'))).toBe("Pinned repos don't fall back");
    expect(screen.getByText(/When Claude resets, new work goes back to it. A worker already on OpenCode Go finishes its stage there./)).toBeTruthy();
  });

  it('with every subscription full, the card lists each with when it is back and which is first', async () => {
    const full = rows({ claude: { limit: { type: 'seven_day', at: FRI } }, go: { limit: { type: 'five_hour', at: AT4 } }, codex: { limit: { type: 'five_hour', at: AT2 } } });
    await tab(serve({ apiRows: full }), CHAIN({ state: { claude_back_at: new Date(FRI).toISOString(), hold: { first_back: { vendor: 'codex', at: new Date(AT2).toISOString() } } } }));
    const card = document.querySelector('[data-verdict="hold"]');
    expect([...card.querySelectorAll('[data-hold-row]')].map(words)).toEqual([
      '1 #1 Claude Max Full · back Fri 09:00', '2 #6 OpenCode Go · kimi-k3.1-pro Full · 5-hour window, back 16:30', '3 #4 Codex Plus Full · 5-hour window, back 14:00 · first back']);
  });
});
