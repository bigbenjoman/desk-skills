import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Usage } from './usage.jsx';
import { CREDIT_RESERVE_USD, level, paceOf, step, usageBadge } from './usage-figures.js';
import { fallbackChain } from './pass.fixture.js';
import { client } from './resources.js';
import { stubServer } from './test-server.js';

// Sunday 29 November 2026, 20:00 local: 132 h into a 7-day window that resets Tuesday 1 December at
// 08:00, so 88% used fills it at Monday 14:00, 18 h before the reset.
const NOW = new Date(2026, 10, 29, 20, 0).getTime();
const RESET = new Date(2026, 11, 1, 8, 0).getTime();
const H5 = new Date(2026, 10, 29, 23, 10).getTime();
const MIN = 60000;

const reading = (d7, at = NOW - MIN, h5 = 32) => ({ five_hour: { pct: h5, resets_at: H5 }, seven_day: { pct: d7, resets_at: RESET }, at, none: [] });
const sub = (name, email, more = {}) => ({ name, email, label: email, plan: 'Max 5x', folder: `~/.claude-logins/${name}`, badge: 'Unused',
  is_default: false, is_fallback: false, off: false, pinned: [], workers: 0, reading: reading(12), limit: null, ...more });
const repo = (name, email, more = {}) => ({ slug: `studia__${name}`, name, email, source: 'row', known: true, on: null, workers: 0, ready: 0, ...more });

// ben@studia.example the default at 88%; studia-web and ai-agents pinned to ops@studia.example (work-2).
// With `fallback`, spare@studia.example (work-4) is Claude's fallback; with `moved` too (by default, while
// `limited`), the last pass of each repo following the default started its new local work there.
// `why` is why the pass moved (the server's fallback.why): at a limit, past the switch share, or past the
// pacing headroom.
function subscriptions({ d7 = 88, limited = false, at = NOW - MIN, fallback = false, moved = fallback && limited, why = limited ? 'limit' : 'pace' } = {}) {
  const def = sub('default', 'ben@studia.example', { plan: 'Max 20x', folder: '~/.claude', badge: 'Default', is_default: true, reading: reading(d7, at),
    limit: limited ? { type: 'seven_day', at: RESET } : null });
  return {
    claude: [def, sub('work-2', 'ops@studia.example', { badge: 'Pinned · 2 repos', pinned: ['studia-web', 'ai-agents'], on: 'work-2' }),
      sub('work-3', 'ben@personal.example', { plan: 'Pro', badge: 'Off', off: true, reading: null }),
      ...(fallback ? [sub('work-4', 'spare@studia.example', { badge: 'Fallback', is_fallback: true, reading: reading(20) })] : [])],
    codex: [sub('default', 'ben@studia.example', { plan: 'Pro', folder: '~/.codex', badge: 'Default', is_default: true, reading: { five_hour: { pct: 9, resets_at: H5 }, seven_day: { pct: 46, resets_at: RESET }, at: NOW - MIN, none: [] } })],
    default_email: 'ben@studia.example',
    fallback: fallback ? { name: 'work-4', email: 'spare@studia.example', active: moved, why: moved ? why : null } : null,
    repos: [
      repo('ai-agents', 'ops@studia.example', { on: 'work-2', workers: 3 }),
      repo('desk-skills', 'ben@studia.example', { source: 'default', on: 'default', ready: 12, workers: limited ? 0 : 4, on_fallback: moved }),
      repo('studia-reports', 'old@studia.example', { source: 'unknown email', known: false }),
      repo('studia-web', 'ops@studia.example', { on: 'work-2' }),
      repo('studia-zendesk', 'ben@studia.example', { source: 'default', on: 'default', on_fallback: moved }),
    ],
    waiting: limited && !moved ? [{ email: 'ben@studia.example', name: 'default', type: 'seven_day', at: RESET, repos: [{ name: 'desk-skills', ready: 12 }, { name: 'studia-zendesk', ready: 0 }] }] : [],
    probe_every_ms: 5 * MIN,
  };
}

const CHAIN = fallbackChain;
const snapshotOf = (subs) => ({ at: new Date(NOW).toISOString(), rev: 1, needs_you: { count: 0, put_off: 0, oldest_at: null }, machine: { running: 7, cap: 30, room: 7, avail_gib: 27.5 },
  repos: [], no_batch: [], tickets: {}, subscriptions: subs });

const ROUTES = { inbox: () => <p>Inbox page</p>, usage: Usage };
async function open(subs = subscriptions()) {
  window.innerWidth = 1440;
  const s = stubServer(snapshotOf(subs));
  render(<App deps={{ get: s.get, Events: s.Events, store: undefined, routes: ROUTES }} />);
  await screen.findByText(/^As of /);
  return s;
}
const cmd = (key) => act(() => { fireEvent.keyDown(window, { key, metaKey: true }); });
const banner = (id) => document.querySelector(`[data-banner="${id}"]`);
const noWrite = () => Promise.reject(new Error('no write in these tests'));
const draw = (subs) => render(<Usage snapshot={snapshotOf(subs)} path="/usage" get={noWrite} />);
// The Usage tab over `s` (serveSubs), once its windows are drawn.
const usageTab = async (s, subs = subscriptions(), more = {}) => {
  const page = render(<Usage snapshot={snapshotOf(subs)} path="/usage" get={s.get} {...more} />);
  await screen.findByRole('table', { name: 'Allowance windows' });
  return page;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the pace', () => {
  it('fills a linear projection before the reset, and none when it does not', () => {
    expect(paceOf({ pct: 88, resets_at: RESET }, NOW)).toEqual({ at: new Date(2026, 10, 30, 14, 0).getTime(), hours: 18 });
    expect(paceOf({ pct: 40, resets_at: RESET }, NOW)).toBe(null);
    expect([step(88), step(89), step(90)]).toEqual([85, 85, 90]);
  });
});

describe('Usage & costs', () => {
  const window_ = (id) => { const r = document.querySelector(`[data-window="${id}"]`); return r && [...r.children].map(text); };

  it('DS-1884 lists each limit of every subscription, with what was reported of it and what desk does', async () => {
    const rows = apiRows();
    rows[0].reading.seven_day = WIN(88, RESET);
    rows[5] = { ...rows[5], limit: { type: 'five_hour', at: H5 }, reading: { ...rows[5].reading, five_hour: WIN(100, H5) } };
    await usageTab(serveSubs({ rows }));
    expect([...screen.getByRole('table', { name: 'Allowance windows' }).querySelectorAll('th')].map((h) => h.textContent)).toEqual(['Account', 'Window', 'Reported', 'Decision']);
    expect(window_('1 seven_day')).toEqual(['#1 Claude Ultra', '7 days', '88% resets Tue 08:00', 'At this pace, full Mon 14:00']);
    expect(window_('6 five_hour')).toEqual(['#6 Go Plus', '5 hours', '100% resets 23:10', 'Hold until 23:10']);
    expect(window_('6 seven_day')).toEqual(['#6 Go Plus', '7 days', '22% resets Mon 06:00', 'Hold: 5-hour limit reached']);
    expect(window_('7 monthly')).toEqual(['#7 Go', 'Month', '3% resets 23 Dec', 'Room left']);
    expect(window_('5 none')).toEqual(['#5 Codex', 'Not reported', 'Unknown', 'Not used: signed out']);
  });

  it('DS-1974 AC1 the link under the windows waits for them, and is drawn afresh when they change height', async () => {
    client.clear();
    const link = () => screen.queryByRole('button', { name: 'Review route eligibility →' });
    const rows = apiRows(), s = serveSubs({ rows });
    const page = (subs) => <Usage snapshot={snapshotOf(subs)} path="/usage" get={s.get} routes={{ models: () => null }} />;
    const { rerender } = render(page(subscriptions({ at: NOW - 60 * MIN })));
    expect(link()).toBeNull();
    await screen.findByRole('table', { name: 'Allowance windows' });
    const was = link();
    expect(was).toBeTruthy();
    rows.pop();
    rerender(page(subscriptions()));
    await waitFor(() => expect(was.isConnected).toBe(false));
    expect(link()).toBeTruthy();
  });

  it('DS-1884 a window nobody has read is unknown, never 0%', async () => {
    const rows = apiRows();
    rows[6].reading = { five_hour: null, seven_day: null, monthly: null, none: [], why: null };
    await usageTab(serveSubs({ rows }));
    expect(['five_hour', 'seven_day', 'monthly'].map((k) => window_(`7 ${k}`).slice(2))).toEqual(Array(3).fill(['Unknown', 'Check before use']));
  });

  it('DS-1884 two logins on one account are one allowance, listed once', async () => {
    const rows = apiRows().map((r) => ({ ...r, pool: r.n === 2 ? 1 : r.n }));
    rows[1].reading = rows[0].reading;
    await usageTab(serveSubs({ rows }));
    expect(window_('1 seven_day')[0]).toBe('#1, #2 Claude Ultra');
    expect(document.querySelector('[data-window^="2 "]')).toBe(null);
  });

  it('DS-1884 a shared allowance is judged by the login in use, not one that is off or signed out', async () => {
    const limit = { type: 'seven_day', at: RESET };
    for (const first of [{ rule: 'off' }, { unusable: { label: 'Signed out', why: 'is signed out' } }]) {
      const rows = apiRows().map((r) => ({ ...r, pool: r.n === 2 ? 1 : r.n }));
      rows[1] = { ...rows[1], reading: rows[0].reading, limit, unusable: null, rule: 'unused' };
      rows[0] = { ...rows[0], limit, ...first };
      await usageTab(serveSubs({ rows }));
      expect(window_('2 seven_day')[3]).toMatch(/^Hold until /);
      expect(document.querySelector('[data-window^="1 "]')).toBe(null);
      cleanup();
    }
  });

  it('DS-1884 the Usage tab holds no control on a subscription: an account opens its page', async () => {
    const go = vi.fn();
    await usageTab(serveSubs(), subscriptions(), { go });
    expect(screen.queryByRole('button', { name: /default|Turn o|Remove|Add subscription|Pin|actions/ })).toBe(null);
    fireEvent.click(screen.getByRole('button', { name: '#6 Go Plus' }));
    expect(go).toHaveBeenCalledWith('/usage/subscriptions/6');
  });

  it('DS-1851 a newer reading draws the figure and the probe stamp afresh, so nothing in them moves along', async () => {
    const rows = apiRows();
    const s = serveSubs({ rows });
    const { rerender } = await usageTab(s, subscriptions({ at: NOW - 60 * MIN }));
    const parts = () => ['[data-window="6 seven_day"] [data-reported]', '[data-stamp]'].map((q) => document.querySelector(q));
    const before = parts();
    rows[5].reading = { ...rows[5].reading, seven_day: WIN(9, MON6) };
    rerender(<Usage snapshot={snapshotOf(subscriptions())} path="/usage" get={s.get} />);
    await waitFor(() => expect(text(parts()[0])).toBe('9% resets Mon 06:00'));
    expect(before.map((e) => e.isConnected)).toEqual([false, false]);
  });

  it('DS-1851 the cards under the windows are drawn afresh as the rows over them change, and stay when they do not', async () => {
    const rows = apiRows();
    const s = serveSubs({ rows });
    const { rerender } = await usageTab(s);
    const spend = () => document.querySelector('[data-spend]');
    const was = spend();
    rows[5].reading = { ...rows[5].reading, seven_day: WIN(23, MON6) };
    rerender(<Usage snapshot={snapshotOf(subscriptions())} path="/usage" get={s.get} />);
    await waitFor(() => expect(window_('6 seven_day')[2]).toBe('23% resets Mon 06:00'));
    expect(spend()).toBe(was);
    rows.pop();
    rerender(<Usage snapshot={snapshotOf(subscriptions())} path="/usage" get={s.get} />);
    await waitFor(() => expect(window_('7 monthly')).toBe(null));
    expect(was.isConnected).toBe(false);
  });

  it('AC4 no standby, rotation or most-room word appears', async () => {
    await usageTab(serveSubs(), subscriptions({ d7: 100, limited: true }));
    expect(document.body.textContent).not.toMatch(/standby|rotation|most room/i);
  });

  it('AC10 a reading over two probe intervals old reads as stale', () => {
    vi.setSystemTime(new Date(2026, 10, 29, 10, 5).getTime());
    draw(subscriptions({ at: new Date(2026, 10, 29, 9, 12).getTime() }));
    expect(document.querySelector('[data-stamp]').textContent).toBe('◌ Probe stale: last read 09:12');
  });

  it('a fresh reading reads as checked, with the next probe', () => {
    draw(subscriptions());
    expect(document.querySelector('[data-stamp]').textContent).toBe('Checked 19:59 · next 20:04');
  });

  it('draws the Subscriptions, Usage and Bills tabs, Usage the current one at /usage', () => {
    draw(subscriptions());
    const nav = within(screen.getByRole('navigation', { name: 'Usage & costs' }));
    expect(nav.getAllByRole('button').map((b) => b.textContent)).toEqual(['Subscriptions', 'Usage', 'Bills']);
    expect(nav.getByRole('button', { name: 'Usage' }).getAttribute('aria-current')).toBe('page');
    expect(nav.getByRole('button', { name: 'Bills' }).getAttribute('aria-current')).toBe(null);
  });

  it('a reading that rounds to 100% with no limit holding reads Tight, never Limit reached', () => {
    expect(level(100, false).word).toBe('Tight');
    expect(level(99, true).word).toBe('Limit reached');
  });

  it('AC9 the Usage tab says in one line where new coding work goes when Claude is full', () => {
    const line = () => { const p = document.querySelector('[data-about]'); expect([p.title, p.className.includes('line-clamp-2 h-[2lh]')]).toEqual([p.textContent, true]); return p.textContent; };
    const with_ = (chain) => render(<Usage snapshot={{ ...snapshotOf(subscriptions()), fallback_chain: chain }} path="/usage" get={noWrite} />);
    draw(subscriptions());
    expect(line()).toBe('Each row is a distinct limit, and logins on one account share theirs. desk never switches subscriptions on its own.');
    cleanup();
    with_(CHAIN());
    expect(line()).toBe('Each row is a distinct limit, and logins on one account share theirs. When Claude is full, new coding work moves to OpenCode Go, then Codex.');
    cleanup();
    with_(CHAIN({ on: false }));
    expect(line()).toContain('When Claude is full, its repos wait for the reset.');
    cleanup();
    with_(CHAIN({ state: { active: 'go', claude_back_at: new Date(RESET).toISOString() } }));
    expect(line()).toContain('Claude is full, so new coding work runs on OpenCode Go until Tue 08:00.');
    cleanup();
    with_(CHAIN({ state: { hold: { first_back: { vendor: 'codex', at: null } } } }));
    expect(line()).toContain('Claude and every subscription in the fallback order are full, so new coding work waits for the first reset.');
  });

  it('subscriptions the server could not read say so, draw no figures, and leave the token cards under them', async () => {
    const get = vi.fn(async () => jsonOf({ error: { code: 'subscription', message: 'subscriptions.md: a row has no name' } }, 409));
    render(<Usage snapshot={snapshotOf({ error: 'x' })} path="/usage" get={get} />);
    await waitFor(() => expect(document.querySelector('[data-subs-error]')).toBeTruthy());
    expect(document.querySelector('[data-subs-error]').textContent).toContain("desk couldn't read this computer's subscriptions: subscriptions.md: a row has no name");
    expect([document.querySelector('[data-window]'), document.querySelector('[data-stamp]')]).toEqual([null, null]);
    expect(document.querySelector('[data-spend]')).toBeTruthy();
  });
});

describe('the usage banners and the sidebar', () => {
  it('AC7 a subscription at its limit shows its banner, with See subscriptions, and it cannot be dismissed', async () => {
    await open(subscriptions({ d7: 100, limited: true }));
    const b = banner('limit default');
    expect(b.textContent).toContain("ben@studia.example has reached its 7-day limit. desk-skills and studia-zendesk wait until Tue 08:00. desk doesn't move them to another subscription.");
    expect(within(b).queryByRole('button', { name: 'Dismiss' })).toBe(null);
    fireEvent.click(within(b).getByRole('button', { name: 'See subscriptions' }));
    expect(document.querySelector('[data-page-title]').textContent).toBe('Usage & costs');
    expect(banner('usage pace')).toBe(null);
  });

  it('a limit no window is named for reads as the usage limit, never the 7-day one', async () => {
    const subs = subscriptions({ d7: 100, limited: true });
    subs.waiting[0] = { ...subs.waiting[0], type: 'unknown', at: null };
    await open(subs);
    expect(banner('limit default').textContent).toContain('ben@studia.example has reached its usage limit. desk-skills and studia-zendesk wait until its limit lifts.');
  });

  it('AC9 Claude full with work on OpenCode Go shows the blue banner instead of the limit one', async () => {
    const subs = subscriptions({ d7: 100, limited: true });
    window.innerWidth = 1440;
    const st = stubServer({ ...snapshotOf(subs), fallback_chain: CHAIN({ state: { active: 'go', claude_back_at: new Date(RESET).toISOString() } }) });
    render(<App deps={{ get: st.get, Events: st.Events, store: undefined, routes: ROUTES }} />);
    await screen.findByText(/^As of /);
    const b = banner('fallback go');
    expect(b.textContent).toContain('Claude is full until Tue 08:00. Repos that code on Claude start new work on OpenCode Go meanwhile. Pinned repos stay put. Commits, reviews and resumes wait for Claude.');
    expect(b.className).toContain('bg-run-bg');
    expect(banner('limit default')).toBe(null);
    fireEvent.click(within(b).getByRole('button', { name: 'See subscriptions' }));
    expect(document.querySelector('[data-page-title]').textContent).toBe('Usage & costs');
  });

  it('AC9 every subscription in the order full shows the amber banner naming which is back first', async () => {
    const subs = subscriptions({ d7: 100, limited: true });
    window.innerWidth = 1440;
    const st = stubServer({ ...snapshotOf(subs), fallback_chain: CHAIN({ state: { hold: { first_back: { vendor: 'codex', at: new Date(H5).toISOString() } } } }) });
    render(<App deps={{ get: st.get, Events: st.Events, store: undefined, routes: ROUTES }} />);
    await screen.findByText(/^As of /);
    const b = banner('fallback hold');
    expect(b.textContent).toContain('Claude, OpenCode Go and Codex are all full. 2 repos wait, with 12 tickets ready. Codex is back first, at 23:10 today.');
    expect(banner('limit default')).toBe(null);
  });

  it('with the order on but Claude not moved, a Claude limit banner no longer says desk never moves work', async () => {
    const subs = subscriptions({ d7: 100, limited: true });
    window.innerWidth = 1440;
    const st = stubServer({ ...snapshotOf(subs), fallback_chain: CHAIN() });
    render(<App deps={{ get: st.get, Events: st.Events, store: undefined, routes: ROUTES }} />);
    await screen.findByText(/^As of /);
    expect(banner('limit default').textContent).toContain('desk-skills and studia-zendesk wait until Tue 08:00.');
    expect(banner('limit default').textContent).not.toMatch(/doesn't move/);
  });

  it('AC8 the 7-day window at 88% shows its banner with See usage', async () => {
    await open();
    const b = banner('usage pace');
    expect(b.textContent).toContain("Claude's 7-day window is at 88% and resets Tue 08:00. At this pace it fills Mon 14:00.");
    fireEvent.click(within(b).getByRole('button', { name: 'See usage' }));
    expect(document.querySelector('[data-page-title]').textContent).toBe('Usage & costs');
  });

  it('AC9 dismissed at 88%, it stays away at 89% and shows again at 90%', async () => {
    const s = await open();
    fireEvent.click(within(banner('usage pace')).getByRole('button', { name: 'Dismiss' }));
    expect(banner('usage pace')).toBe(null);
    s.send('home', { subscriptions: subscriptions({ d7: 89 }) });
    expect(banner('usage pace')).toBe(null);
    s.send('home', { subscriptions: subscriptions({ d7: 90 }) });
    expect(banner('usage pace').textContent).toContain("Claude's 7-day window is at 90%");
  });

  it('AC14 ⌘5 opens Usage & costs, and the sidebar shows 88% in amber', async () => {
    await open();
    const item = screen.getByRole('button', { name: /^Usage & costs/ });
    expect(item.getAttribute('title')).toBe('Usage & costs ⌘5');
    const fig = item.querySelector('[data-badge="usage"]');
    expect(fig.textContent).toBe('88%');
    expect(fig.className).toContain('text-needs');
    cmd('5');
    expect(document.querySelector('[data-page-title]').textContent).toBe('Usage & costs');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Usage & costs');
  });

  it('the sidebar figure is grey under 85%, from the fullest window a repo runs on', () => {
    expect(usageBadge(subscriptions({ d7: 60 }))).toEqual({ pct: 60, hot: false });
    expect(usageBadge(subscriptions({ d7: 85 }))).toEqual({ pct: 85, hot: true });
  });

  it('the sidebar figure counts the Codex default every review runs on', () => {
    const subs = subscriptions({ d7: 60 });
    subs.codex[0].reading.seven_day.pct = 88;
    expect(usageBadge(subs)).toEqual({ pct: 88, hot: true });
  });
});

// ---- the Subscriptions tab (DS-1285): GET /api/subscriptions, desk-env's numbered rows ----
const WIN = (pct, resets_at) => ({ pct, resets_at, status: null });
const MON6 = new Date(2026, 10, 30, 6, 0).getTime();
const DEC23 = new Date(2026, 11, 23, 0, 0).getTime();
const TP = 'vercel-token-pass';
const PLANS = { claude: 'Claude', codex: 'Codex', 'opencode-go': 'Go', [TP]: 'Token Pass' };
const row = (n, kind, name, more = {}) => ({ n, kind, name, account: `${name}@studia.example`, plan: null, model: null, coding: null, reviews: null, coding_repos: [], reviews_repos: [],
  rule: 'unused', unusable: null, reading: { five_hour: null, seven_day: null, monthly: null, none: ['five_hour', 'seven_day', 'monthly'], why: null }, workers: null, limit: null,
  plan_label: kind === 'claude' && more.plan ? `Claude ${more.plan}` : more.plan ?? PLANS[kind], model_label: kind !== 'opencode-go' && kind !== TP ? 'n/a' : more.model?.replace(`${kind}/`, '') ?? 'not set', ...more });
const apiRows = () => [
  row(1, 'claude', 'login-3', { plan: 'Ultra', reading: { five_hour: null, seven_day: WIN(25, RESET), monthly: null, none: ['five_hour', 'monthly'] } }),
  row(2, 'claude', 'login-4', { plan: 'Ultra', reviews_repos: ['studia__ai-agents'] }),
  row(3, 'claude', 'login-5', { plan: 'Ultra' }),
  row(4, 'codex', 'default', { reviews: 'default', reviews_repos: ['studia__desk-skills', 'studia__studia-web'], reading: { five_hour: null, seven_day: WIN(31, MON6), monthly: null, none: ['five_hour', 'monthly'] }, workers: { local: 2, cloud: 0 } }),
  row(5, 'codex', 'login-3', { unusable: { label: 'Signed out', why: 'is signed out' } }),
  row(6, 'opencode-go', 'opencode-go', { plan: 'Go Plus', model: 'opencode-go/kimi-k3.1-pro', coding: 'default', coding_repos: ['studia__desk-skills', 'studia__studia-web', 'studia__ai-agents'],
    reading: { five_hour: WIN(9, H5), seven_day: WIN(22, MON6), monthly: WIN(13, DEC23), none: [] }, workers: { local: 6, cloud: 0 } }),
  row(7, 'opencode-go', 'second', { model: 'opencode-go/kimi-k3.1-pro', reading: { five_hour: WIN(0, H5), seven_day: WIN(5, MON6), monthly: WIN(3, DEC23), none: [] } }),
];
const apiRepos = () => [
  { slug: 'studia__ai-agents', coding: 6, coding_pinned: false, reviews: 2, reviews_pinned: true, same_reviewer: false },
  { slug: 'studia__desk-skills', coding: 6, coding_pinned: false, reviews: 4, reviews_pinned: false, same_reviewer: false },
  { slug: 'studia__studia-web', coding: 6, coding_pinned: false, reviews: 4, reviews_pinned: false, same_reviewer: false },
];
const jsonOf = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
// A server for the tab: its rows and repos as given, writes recorded in `calls`, and PUT /api/repos/<slug>/<role> applied.
// GET …/<n>/models answers `models`; PUT …/<n>/model applies the model to the row; POST /api/subscriptions
// answers `add` and, once it took, lists the new row last; GET /api/subscriptions/<n> is the row with
// `key()` as its key check.
const MODELS = () => [
  { model: 'opencode-go/kimi-k3.1-pro', benched: true, current: true },
  { model: 'opencode-go/kimi-k3.2', benched: true, current: false },
  { model: 'opencode-go/glm-5', benched: false, current: false },
];
const KEY_FILE = '~/.config/desk/opencode-logins/work-kimi.key';
const BENCH = 'node ~/.claude/desk/bin/bench.mjs --tasks tasks.json --arm opus --arm go=opencode-go/<model> --max-budget-usd <usd>, then node ~/.claude/desk/bin/bench-report.mjs --tasks tasks.json';
function serveSubs({ rows = apiRows(), repos = apiRepos(), role = () => ({ exit: 0, stdout: '', stderr: '', was: null }), down = false,
  models = () => jsonOf({ subscription: 6, models: MODELS() }), model = () => ({ exit: 0, stdout: '', stderr: '' }),
  add = () => ({ exit: 0, stdout: '#8 opencode-go work-kimi: added.\n', stderr: '', n: 8, key_file: KEY_FILE }),
  key = () => ({ state: 'missing', label: 'waiting for key', why: `the key file ${KEY_FILE} does not exist: write the provider's key into it, then chmod 600 ${KEY_FILE}` }),
  keyFile = (b) => jsonOf({ kind: b.kind, name: b.name, key_file: `~/.config/desk/vercel-token-pass-logins/${b.name}.key`, key_command: 'vercel ai-gateway api-keys create --token-pass' }) } = {}) {
  const calls = [];
  const get = vi.fn(async (url, init) => {
    if (down) throw new TypeError('fetch failed');
    if (url === '/api/subscriptions' && init?.method === 'POST') {
      const body = JSON.parse(init.body);
      calls.push({ method: 'POST', url, body });
      const out = add(body);
      if (out.exit === 0) rows.push(row(out.n, body.kind, body.name, { account: null }));
      return jsonOf(out, out.error ? 400 : out.exit === 0 ? 200 : 409);
    }
    if (url === '/api/subscriptions/key-file' && init?.method === 'POST') {
      const body = JSON.parse(init.body);
      calls.push({ method: 'POST', url, body });
      return keyFile(body);
    }
    if (url === '/api/subscriptions') return jsonOf({ file: '~/.config/desk/subscriptions.md', exists: true, errors: [], subscriptions: rows, repos, bench: BENCH });
    if (/^\/api\/subscriptions\/\d+\/models$/.test(url)) return models(url);
    const one = /^\/api\/subscriptions\/(\d+)$/.exec(url);
    if (one) {
      const r = rows.find((x) => x.n === Number(one[1]));
      return r ? jsonOf({ ...r, key: key(), key_file: KEY_FILE }) : jsonOf({ error: { code: 'no_subscription', message: `There is no subscription #${one[1]}.` } }, 404);
    }
    const mp = /^\/api\/subscriptions\/(\d+)\/model$/.exec(url);
    if (mp && init?.method === 'PUT') {
      const body = JSON.parse(init.body);
      calls.push({ method: 'PUT', url, body });
      const out = model(body);
      if (out.exit === 0) {
        const r = rows.find((x) => x.n === Number(mp[1]));
        Object.assign(r, { model: body.model, model_label: body.model.replace(`${r.kind}/`, '') });
      }
      return jsonOf(out, out.exit === 0 ? 200 : 409);
    }
    const m = /^\/api\/repos\/([^/]+)\/(coding|reviews)$/.exec(url);
    if (m && init?.method === 'PUT') {
      const body = JSON.parse(init.body);
      calls.push({ method: 'PUT', url, body });
      const r = repos.find((x) => x.slug === m[1]);
      r[m[2]] = body.subscription === 'default' ? (m[2] === 'coding' ? 6 : 4) : body.subscription;
      r[`${m[2]}_pinned`] = body.subscription !== 'default';
      r.same_reviewer = r.coding === r.reviews;
      return jsonOf({ exit: 0, stdout: '', stderr: '' });
    }
    if (/^\/api\/subscriptions\/\d+\/role$/.test(url) && init?.method === 'POST') {
      const body = JSON.parse(init.body);
      calls.push({ method: 'POST', url, body });
      const out = role(url, body);
      return jsonOf(out, out.exit === 0 ? 200 : 409);
    }
    return Promise.reject(new Error(`no ${url} in these tests`));
  });
  return { get, calls };
}
// The snapshot's side of the tab: the repos' names and ready counts, and who waits on a limit.
const tabSubs = (more = {}) => ({ ...subscriptions(), ...more });
const subsTab = async (s, subs = tabSubs()) => {
  window.innerWidth = 1440;
  return render(<Usage snapshot={snapshotOf(subs)} path="/usage/subscriptions" get={s.get} />);
};
const rowOf = (n) => document.querySelector(`[data-sub-row="${n}"]`);
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
// A table row's cells as they read, one space apart.
const cells = (tr) => [...tr.children].map(text).join(' ').replace(/\s+/g, ' ').trim();
// apiRows with #1 as the coding default, so #6 can be made it.
const codingOnOne = () => apiRows().map((r) => ({ ...r, coding: r.n === 1 ? 'default' : null }));

describe('the Subscriptions tab', () => {
  it('AC1 lists every subscription as desk-q numbers it, with its roles and its limits', async () => {
    await subsTab(serveSubs());
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect([...document.querySelectorAll('table')[0].querySelectorAll('th')].map((h) => h.textContent)).toEqual(['Plan', 'Scope', 'Allowance', 'Next check', 'Actions']);
    expect(document.querySelectorAll('[data-sub-row]').length).toBe(7);
    const said = (n) => ['[data-place]', '[data-scope]', '[data-work]', '[data-allowance]', '[data-figures]', '[data-next]'].map((q) => { const el = rowOf(n).querySelector(q); return el && text(el); });
    expect(said(6)).toEqual(['#6 Go Plus', 'OpenCode Gokimi-k3.1-pro', 'Coding: all repos · 6 workers', 'Included', '5h 9% · 7d 22% · month 13%', 'Resets 23:10']);
    expect(said(4)).toEqual(['#4 Codex', 'Codex', 'Reviews: all repos · 2 workers', 'Included', '7d 31%', 'Resets Mon 06:00']);
    expect(said(2)).toEqual(['#2 Claude Ultra', 'Claude Code', 'Reviews: 1 repo', 'Not read', null, 'Check before use']);
    expect(said(5)).toEqual(['#5 Codex', 'Codex', 'Unused', 'Signed out', null, 'Sign it in again']);
    expect(cells(rowOf(6))).toContain('opencode-go@studia.example');
    expect(document.querySelector('[data-roles]').textContent).toBe('Coding uses #6 Go Plus · Reviews use #4 Codex · 8 workers running');
  });

  it('DS-1851 AC2: with no snapshot yet, the tables wait for the parts it draws over them, and are drawn afresh if one comes later', async () => {
    const s = serveSubs();
    const at = (snapshot, sized) => <Usage snapshot={snapshot} sized={sized} path="/usage/subscriptions" get={s.get} />;
    const body = () => document.querySelector('[data-subs-body]');
    const { rerender } = render(at(null, false));
    await act(async () => { await Promise.all(s.get.mock.results.map((r) => r.value.catch(() => {}))); });
    expect(s.get.mock.calls.some(([url]) => url === '/api/subscriptions')).toBe(true);
    expect(body()).toBeNull();
    // The server answered without a snapshot, or is down: nothing is left to wait for.
    rerender(at(null, true));
    await screen.findByRole('heading', { name: 'Repos' });
    const early = body();
    rerender(at({ ...snapshotOf(tabSubs()), fallback_chain: CHAIN() }, true));
    await screen.findByRole('heading', { name: 'When Claude is full' });
    expect(early.isConnected).toBe(false);
    const drawn = body();
    rerender(at({ ...snapshotOf(tabSubs()), fallback_chain: CHAIN() }, true));
    expect(body()).toBe(drawn);
  });

  it('DS-1851 AC2: a tab whose list cannot be read says so without waiting for the snapshot', async () => {
    render(<Usage snapshot={null} sized={false} path="/usage/subscriptions" get={serveSubs({ down: true }).get} />);
    await waitFor(() => expect(document.querySelector('[data-server-down]')).toBeTruthy());
  });

  it('DS-1851 the line of defaults stays on one line as the worker count joins it: the read stamp takes only the room it leaves', async () => {
    await subsTab(serveSubs());
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const roles = document.querySelector('[data-roles]');
    expect(roles.className).toContain('min-w-0 truncate');
    expect(roles.title).toBe('Coding uses #6 Go Plus · Reviews use #4 Codex · 8 workers running');
    expect(roles.nextElementSibling.className).toBe('desk-resource-stamp flex-[1_0_0%]!');
  });

  it('DS-1851 each select keeps its text on one line, whole in its title, in a width the text does not set', async () => {
    const s = serveSubs({ repos: apiRepos().map((r) => ({ ...r, same_reviewer: true })) });
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const model = rowOf(6).querySelector('[data-model-select]');
    expect(model.title).toBe('kimi-k3.1-pro');
    expect(model.className).toContain('w-full');
    expect(model.firstElementChild.className).toContain('truncate');
    const pins = [...document.querySelectorAll('[data-pin]')];
    expect(pins).toHaveLength(6);
    for (const pin of pins) {
      expect(pin.title).toBe(text(pin));
      expect(pin.firstElementChild.className).toContain('truncate');
      expect(pin.closest('[data-pin-wide]').className).toMatch(/\bw-54\b.*\bshrink-0\b/);
    }
  });

  it('AC2 Use for coding makes the row the default and a toast says who finishes where, with Undo', async () => {
    const s = serveSubs({ rows: codingOnOne(), role: () => ({ exit: 0, stdout: '', stderr: '', was: { n: 1, kind: 'claude', name: 'login-3', workers: { local: 2, cloud: 1 } } }) });
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    fireEvent.click(within(rowOf(6)).getByRole('button', { name: '#6 Go Plus actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Use for coding/ }));
    const toast = await screen.findByText('Coding now uses #6 Go Plus. 3 workers finish on #1 Claude Ultra.');
    expect(s.calls).toEqual([{ method: 'POST', url: '/api/subscriptions/6/role', body: { role: 'coding', kind: 'opencode-go', name: 'opencode-go' } }]);
    expect(within(toast.closest('[data-toast]')).getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('AC3 Undo puts the previous default back', async () => {
    const s = serveSubs({ rows: codingOnOne(), role: () => ({ exit: 0, stdout: '', stderr: '', was: { n: 1, kind: 'claude', name: 'login-3', workers: null } }) });
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    fireEvent.click(within(rowOf(6)).getByRole('button', { name: '#6 Go Plus actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Use for coding/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await vi.waitFor(() => expect(s.calls.length).toBe(2));
    expect(s.calls[1]).toEqual({ method: 'POST', url: '/api/subscriptions/1/role', body: { role: 'coding', kind: 'claude', name: 'login-3' } });
  });

  it('a refusal from desk shows as written, with no Undo', async () => {
    const s = serveSubs({ role: () => ({ exit: 1, stdout: '', stderr: 'subscription: #6 cannot review\n' }) });
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    fireEvent.click(within(rowOf(6)).getByRole('button', { name: '#6 Go Plus actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Use for reviews/ }));
    expect((await screen.findByText(/Couldn't change reviews/)).textContent).toContain('subscription: #6 cannot review');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBe(null);
  });

  // The fake takes the pin as a desk that can code on Codex would; today's desk refuses it, which the
  // next test covers.
  it('AC4 a repo pinned from its Codes on select reads Pinned · #4 Codex, and a matching reviewer is badged', async () => {
    const s = serveSubs();
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const web = () => document.querySelector('[data-repo-row="studia-web"]');
    fireEvent.click(within(web()).getByRole('button', { name: 'studia-web codes on' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Pin to #4 Codex/ }));
    await vi.waitFor(() => expect(text(web().querySelector('[data-pin="coding"]'))).toBe('Pinned · #4 Codex'));
    expect(s.calls).toEqual([{ method: 'PUT', url: '/api/repos/studia__studia-web/coding', body: { subscription: 4, kind: 'codex', name: 'default' } }]);
    expect(within(web()).getByText('Same reviewer')).toBeTruthy();
    expect(within(document.querySelector('[data-repo-row="desk-skills"]')).queryByText('Same reviewer')).toBe(null);
  });

  it('a pin desk refuses shows its text, and the cell stays as it was', async () => {
    const s = serveSubs();
    const take = s.get.getMockImplementation();
    s.get.mockImplementation(async (url, init) => (init?.method === 'PUT' ? jsonOf({ exit: 1, stdout: '', stderr: 'desk cannot code on codex yet\n' }, 409) : take(url, init)));
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const web = document.querySelector('[data-repo-row="studia-web"]');
    fireEvent.click(within(web).getByRole('button', { name: 'studia-web codes on' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Pin to #4 Codex/ }));
    expect((await screen.findByText(/Couldn't pin studia-web/)).textContent).toContain('desk cannot code on codex yet');
    expect(text(web.querySelector('[data-pin="coding"]'))).toBe('Default · #6 Go Plus');
  });

  it('the rows are read again when the usage reading moves', async () => {
    const s = serveSubs();
    const page = await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const before = s.get.mock.calls.filter(([u]) => u === '/api/subscriptions').length;
    page.rerender(<Usage snapshot={snapshotOf(tabSubs())} path="/usage/subscriptions" get={s.get} />);
    await vi.waitFor(() => expect(s.get.mock.calls.filter(([u]) => u === '/api/subscriptions').length).toBe(before + 1));
  });

  it('a first read slower than the next tick is still shown, and the tick is read after it', async () => {
    const s = serveSubs();
    const take = s.get.getMockImplementation();
    const held = [];
    s.get.mockImplementation((url, init) => (url === '/api/subscriptions' ? new Promise((done) => held.push(() => done(take(url, init)))) : take(url, init)));
    const page = await subsTab(s);
    page.rerender(<Usage snapshot={snapshotOf(tabSubs())} path="/usage/subscriptions" get={s.get} />);
    expect(held.length).toBe(1);
    held[0]();
    expect(await screen.findByRole('heading', { name: 'Subscriptions' })).toBeTruthy();
    await vi.waitFor(() => expect(held.length).toBe(2));
  });

  it('a repo is pinned back to the default from the same menu', async () => {
    const s = serveSubs();
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const ai = document.querySelector('[data-repo-row="ai-agents"]');
    expect(text(ai.querySelector('[data-pin="reviews"]'))).toBe('Pinned · #2 Claude Ultra');
    fireEvent.click(within(ai).getByRole('button', { name: 'ai-agents reviewed by' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Default: #4 Codex/ }));
    await vi.waitFor(() => expect(s.calls).toEqual([{ method: 'PUT', url: '/api/repos/studia__ai-agents/reviews', body: { subscription: 'default' } }]));
  });

  it('AC5 the coding subscription at its limit shows an amber banner naming it, the repos waiting and when it lifts', async () => {
    const rows = apiRows();
    rows[5] = { ...rows[5], limit: { type: 'five_hour', at: H5 }, reading: { ...rows[5].reading, five_hour: WIN(100, H5) } };
    const s = serveSubs({ rows });
    await subsTab(s, tabSubs({ waiting: [{ name: 'opencode-go', type: 'five_hour', at: H5, repos: ['ai-agents', 'desk-skills', 'studia-web'].map((name) => ({ name, ready: 0 })) }] }));
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const b = document.querySelector('[data-limit-banner="6"]');
    expect(b.getAttribute('role')).toBe('alert');
    expect(text(b)).toContain('#6 Go Plus has used its 5-hour allowance. ai-agents, desk-skills and studia-web wait until 23:10');
    expect(within(b).getByRole('button', { name: 'Pin a repo elsewhere' })).toBeTruthy();
    fireEvent.click(within(b).getByRole('button', { name: 'Use #7 Go for coding' }));
    await vi.waitFor(() => expect(s.calls[0]).toEqual({ method: 'POST', url: '/api/subscriptions/7/role', body: { role: 'coding', kind: 'opencode-go', name: 'second' } }));
  });

  it('no banner while the coding subscription has room', async () => {
    await subsTab(serveSubs());
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(document.querySelector('[data-limit-banner]')).toBe(null);
  });

  it('AC6 a signed-out subscription says so, and its menu items are off with the reason', async () => {
    await subsTab(serveSubs());
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(within(rowOf(5)).getByText('Signed out')).toBeTruthy();
    fireEvent.click(within(rowOf(5)).getByRole('button', { name: '#5 Codex actions' }));
    for (const name of [/Use for coding/, /Use for reviews/]) {
      const item = screen.getByRole('menuitem', { name });
      expect(item.disabled).toBe(true);
      expect(item.getAttribute('title')).toBe('login-3@studia.example is signed out: sign it in again first.');
    }
  });

  it('AC7 with the server down it says so rather than showing an empty table', async () => {
    await subsTab(serveSubs({ down: true }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Desk's server didn't answer, so the subscriptions can't be read.");
    // AC6 (DS-1732): with nothing kept, a dash and the inline error line, not a box.
    expect(alert.closest('[data-server-down]').textContent.startsWith('—')).toBe(true);
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByText("Desk can't reach its local server")).toBeNull();
    expect(document.querySelector('[data-sub-row]')).toBe(null);
  });
});

// The Subscriptions tab with ai-agents' coding as `coding` and the snapshot's word on its account as `sr`.
const cannot = async (coding, sr, rows = apiRows()) => {
  const repos = apiRepos();
  Object.assign(repos[0], coding);
  const subs = tabSubs();
  subs.repos = subs.repos.map((r) => (r.name === 'ai-agents' ? { ...r, ...sr } : r));
  await subsTab(serveSubs({ rows, repos }), subs);
  await screen.findByRole('heading', { name: 'Subscriptions' });
  return [...document.querySelectorAll('[data-cannot]')].map((p) => [p.dataset.cannot, p.textContent]);
};

describe('DS-1884 what the Subscriptions tab took over from Usage', () => {
  it('a repo pinned to an account nothing here is signed in to cannot start work', async () => {
    expect(await cannot({ coding: null, coding_pinned: true }, { email: 'old@studia.example', known: false }))
      .toEqual([['ai-agents', "No subscription on this computer is signed in to old@studia.example, so ai-agents can't start work. Pick another subscription for it, or add one signed in to that account."]]);
  });
  it('a repo pinned to a login set off, one on an off row, and one with no default each say what to do', async () => {
    expect((await cannot({ coding: null, coding_pinned: true }, { email: 'ben@personal.example', off: 'work-3' }))[0][1])
      .toBe("The subscription on this computer signed in to ben@personal.example, work-3, is off, so ai-agents can't start work. Turn work-3 back on, or pick another subscription for it.");
    cleanup();
    const rows = apiRows();
    rows[2].rule = 'off';
    expect((await cannot({ coding: 3, coding_pinned: true }, {}, rows))[0][1]).toBe("#3 Claude Ultra is off, so ai-agents can't start work. Turn it back on from its page, or pick another subscription for it.");
    cleanup();
    expect((await cannot({ coding: null }, {}))[0][1]).toBe("This computer has no coding default, so ai-agents can't start work. Set one, or pick another subscription for it.");
  });
  it('a repo whose row could not be read says nothing of an account', async () => {
    expect(await cannot({ coding: null }, { email: null, unread: true })).toEqual([]);
  });

  it('a pin is undone from its toast, and an undo offers none', async () => {
    const s = serveSubs();
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    fireEvent.click(within(document.querySelector('[data-repo-row="ai-agents"]')).getByRole('button', { name: 'ai-agents reviewed by' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Default: #4 Codex/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await vi.waitFor(() => expect(s.calls.map((c) => c.body)).toEqual([{ subscription: 'default' }, { subscription: 2, kind: 'claude', name: 'login-4' }]));
    await screen.findByText('ai-agents is reviewed on #2 Claude Ultra.');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBe(null);
  });
});

// ---- one subscription's page (DS-1884) ----
const SECRET = { account: 'boss@employer.example', name: 'employer-login', folder: '~/.claude-logins/employer', plan: 'Employer plan', reading: { five_hour: null, seven_day: WIN(77, RESET), monthly: null, none: [] } };
// The row of another owner's subscription, as the server gives it (subscription-owners.mjs restrictedRow).
const RESTRICTED = { n: 3, kind: 'claude', name: null, account: null, plan: null, model: null, coding: null, reviews: null, coding_repos: [], reviews_repos: [], restricted: true, reading: null, workers: null, limit: null, unusable: null, plan_label: 'Claude', model_label: 'n/a', pool: 3 };
const ROUTE = (id, release, effort, state = 'ready') => ({ id, release, publisher: 'glint', effort, harness: 'claude', path: `glint/${release.toLowerCase()}`, state });
function accountPage(answer, { n = 1, subs = subscriptions(), ...more } = {}) {
  const get = vi.fn(async (url) => { if (url === `/api/subscriptions/${n}`) return typeof answer === 'function' ? answer() : jsonOf(answer); throw new Error(`no ${url} in these tests`); });
  const at = (s = subs) => <Usage snapshot={snapshotOf(s)} path={`/usage/subscriptions/${n}`} get={get} {...more} />;
  return { get, at, ...render(at()) };
}

describe('DS-1884 a subscription\'s page', () => {
  it('AC1 two routes on one plan show its capacity once, then each route by name with none of it', async () => {
    accountPage({ ...apiRows()[0], pool: 1, shared_with: [2], routes_state: 'current', routes: [ROUTE('a', 'Pro', 'high'), ROUTE('b', 'Pro', 'low', 'held')] });
    await screen.findByRole('heading', { name: '#1 Claude Ultra' });
    expect(document.querySelectorAll('[data-capacity]').length).toBe(1);
    expect([...document.querySelectorAll('[data-window]')].map((r) => [...r.children].map(text))).toEqual([['7 days', '25% resets Tue 08:00', 'Room left']]);
    expect(document.body.textContent.match(/25%/g).length).toBe(1);
    expect(screen.getByText('One allowance, shared by 2 routes and login #2.')).toBeTruthy();
    expect([...document.querySelectorAll('[data-route]')].map((r) => [...r.children].map(text))).toEqual([['Pro · High', 'Claude Code', 'glint/pro', 'Ready'], ['Pro · Low', 'Claude Code', 'glint/pro', 'Held']]);
  });

  it('AC3 another owner\'s opens from its row to a refusal, with none of its figures or fields anywhere', async () => {
    const rows = apiRows();
    rows[2] = RESTRICTED;
    const s = serveSubs({ rows });
    const go = vi.fn();
    const page = render(<Usage snapshot={snapshotOf(tabSubs())} path="/usage/subscriptions" get={s.get} go={go} />);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(text(rowOf(3))).toBe('#3 ClaudeAnother owner’sClaude CodeRestrictedNot shown');
    expect(within(rowOf(3)).queryByRole('button', { name: /actions/ })).toBe(null);
    expect(screen.getByText(/One belongs to another owner, so its figures stay hidden\.$/)).toBeTruthy();
    fireEvent.click(within(rowOf(3)).getByRole('button', { name: '#3 Claude' }));
    expect(go).toHaveBeenCalledWith('/usage/subscriptions/3');
    page.unmount();
    accountPage(() => jsonOf({ error: { code: 'restricted', message: 'Subscription #3 belongs to another owner.' } }, 403), { n: 3 });
    expect(await screen.findByRole('heading', { name: 'This subscription belongs to another owner' })).toBe(document.activeElement);
    expect([document.querySelector('[data-window]'), document.querySelector('[data-route]'), document.querySelector('[data-card-actions]')]).toEqual([null, null, null]);
    expect(screen.getByRole('button', { name: '← All subscriptions' })).toBeTruthy();
  });

  it('AC3 one that becomes another owner\'s while its page is open keeps none of what it showed', async () => {
    let shut = false;
    const p = accountPage(() => (shut ? jsonOf({ error: { code: 'restricted', message: 'no' } }, 403) : jsonOf({ ...apiRows()[0], ...SECRET, shared_with: [], routes: [] })));
    await screen.findByText(/77%/);
    shut = true;
    p.rerender(p.at(subscriptions()));
    await screen.findByRole('heading', { name: 'This subscription belongs to another owner' });
    expect(document.body.textContent).not.toMatch(/77%|employer|boss@/i);
  });

  it('a number that has become another subscription\'s says so, and shows none of its figures', async () => {
    let row_ = apiRows()[0];
    const p = accountPage(() => jsonOf({ ...row_, shared_with: [], routes: [] }));
    await screen.findByRole('heading', { name: '#1 Claude Ultra' });
    row_ = { ...apiRows()[5], n: 1 };
    p.rerender(p.at(subscriptions()));
    await screen.findByRole('heading', { name: '#1 is another subscription now' });
    expect(document.querySelector('[data-window]')).toBe(null);
  });

  it('a number opened again after a renumbering shows the subscription it is now, not a warning', async () => {
    let row_ = apiRows()[0];
    const p = accountPage(() => jsonOf({ ...row_, shared_with: [], routes: [] }));
    await screen.findByRole('heading', { name: '#1 Claude Ultra' });
    p.unmount();
    row_ = { ...apiRows()[5], n: 1 };
    render(p.at());
    expect(await screen.findByRole('heading', { name: '#1 Go Plus' })).toBeTruthy();
    expect(screen.queryByText(/another subscription now/)).toBe(null);
  });

  it('a subscription desk failed to read gives its reason and Try again, and never says it does not exist', async () => {
    let out = true;
    accountPage(() => (out ? jsonOf({ error: { code: 'subscription', message: '#1 changed while it was read. Read it again.' } }, 409) : jsonOf({ ...apiRows()[0], shared_with: [], routes: [] })));
    expect((await screen.findByRole('alert')).textContent).toContain("desk couldn't read this subscription: #1 changed while it was read. Read it again.");
    expect(screen.queryByRole('heading', { name: /There is no subscription/ })).toBe(null);
    out = false;
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: '#1 Claude Ultra' })).toBeTruthy();
  });

  it('a number nobody has, a server that is down and a plan with no route each say so', async () => {
    accountPage(() => jsonOf({ error: { code: 'no_subscription', message: 'There is no subscription #1.' } }, 404));
    expect(await screen.findByRole('heading', { name: 'There is no subscription #1' })).toBeTruthy();
    cleanup();
    accountPage(() => { throw new TypeError('fetch failed'); });
    expect((await screen.findByRole('alert')).textContent).toContain("Desk's server didn't answer, so this subscription can't be read.");
    cleanup();
    accountPage({ ...apiRows()[0], shared_with: [], routes_state: 'absent', routes: [] });
    expect((await screen.findByText(/no route on this plan yet/)).textContent).toBe('The model catalogue lists no route on this plan yet.');
  });

  it('opens with focus on its title, under the Subscriptions tab, and links back and to the models', async () => {
    const go = vi.fn();
    accountPage({ ...apiRows()[0], shared_with: [], routes: [] }, { go, routes: { models: () => null } });
    await waitFor(() => expect(document.activeElement.textContent).toBe('#1 Claude Ultra'));
    expect(screen.getByRole('button', { name: 'Subscriptions' }).getAttribute('aria-current')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '← All subscriptions' }));
    fireEvent.click(screen.getByRole('button', { name: 'View my models →' }));
    expect(go.mock.calls.map(([to]) => to)).toEqual(['/usage/subscriptions', '/models']);
  });
});

it('DS-1889 the Repos table on the Subscriptions tab links to what each ticket waits for, only where there is a Models screen', async () => {
  const go = vi.fn(), s = serveSubs(), shown = (routes) => render(<Usage snapshot={null} sized path="/usage/subscriptions" go={go} get={s.get} routes={routes} />);
  shown({ models: () => null });
  fireEvent.click(await screen.findByRole('button', { name: 'See what each ticket waits for →' }));
  expect(go.mock.calls).toEqual([['/models/routing']]);
  cleanup();
  shown({});
  expect(await screen.findByRole('heading', { name: 'Repos' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'See what each ticket waits for →' })).toBe(null);
});

// ---- a Go row's Model select (board E4) ----
const openModels = async (n = 6, tag = '#6 Go Plus') => {
  fireEvent.click(within(rowOf(n)).getByRole('button', { name: `${tag} model` }));
  return screen.findByRole('menu', { name: `${tag} model` });
};

describe("a Go subscription's model", () => {
  it("AC1 the Model select lists OpenCode's models, benched ones choosable and the rest off and badged, then Bench a model…", async () => {
    const s = serveSubs();
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(within(rowOf(1)).queryByRole('button', { name: /model$/ })).toBe(null);
    const menu = await openModels();
    expect(s.get).toHaveBeenCalledWith('/api/subscriptions/6/models');
    await within(menu).findByRole('menuitem', { name: /kimi-k3\.2/ });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.firstChild.textContent)).toEqual(['kimi-k3.1-pro', 'kimi-k3.2', 'glm-5', 'Bench a model…']);
    expect(items.slice(0, 3).map((i) => within(i).getByText(/benched$/i).textContent)).toEqual(['Benched', 'Benched', 'Not benched']);
    expect(items.map((i) => !!within(i).queryByLabelText('current'))).toEqual([true, false, false, false]);
    expect(items.map((i) => i.disabled)).toEqual([false, false, true, false]);
    expect(items[2].getAttribute('title')).toBe("Not benched, so desk won't run it on tickets.");
    fireEvent.click(items[3]);
    expect((await screen.findByText(/^To bench a model, run /)).textContent).toBe(`To bench a model, run ${BENCH}. Once it passes, choose it here.`);
  });

  it('AC2 a benched model picked shows in the row, and the toast says running workers finish on the old one', async () => {
    const s = serveSubs();
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const menu = await openModels();
    fireEvent.click(await within(menu).findByRole('menuitem', { name: /kimi-k3\.2/ }));
    await vi.waitFor(() => expect(text(rowOf(6).querySelector('[data-model-select]'))).toBe('kimi-k3.2'));
    expect(s.calls).toEqual([{ method: 'PUT', url: '/api/subscriptions/6/model', body: { model: 'opencode-go/kimi-k3.2', kind: 'opencode-go', name: 'opencode-go' } }]);
    expect(screen.getByText('#6 Go Plus now codes with kimi-k3.2. Running workers finish on kimi-k3.1-pro; new workers use kimi-k3.2.')).toBeTruthy();
  });

  it("a model desk refuses shows its text, and an unreadable list says why", async () => {
    const s = serveSubs({ model: () => ({ exit: 1, stdout: '', stderr: 'opencode-go/kimi-k3.2 has not been benched\n' }) });
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    fireEvent.click(await within(await openModels()).findByRole('menuitem', { name: /kimi-k3\.2/ }));
    expect((await screen.findByText(/Couldn't change #6 Go Plus's model/)).textContent).toContain('has not been benched');
    expect(text(rowOf(6).querySelector('[data-model-select]'))).toBe('kimi-k3.1-pro');
    cleanup();
    await subsTab(serveSubs({ models: () => jsonOf({ error: { code: 'subscription', message: "OpenCode's model list could not be read" } }, 409) }));
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const menu = await openModels();
    expect((await within(menu).findByRole('alert')).textContent).toBe("desk couldn't read OpenCode's models: OpenCode's model list could not be read Try again");
    expect(within(menu).getByRole('menuitem', { name: 'Bench a model…' })).toBeTruthy();
    // However long the reason, it wraps inside the window, though the cell the menu sits in cuts its own text.
    expect(menu.className).toMatch(/\bwhitespace-normal\b/);
    expect(menu.style.maxWidth).toBe('420px');
  });

  it("DS-1851 a menu near the window's edge is no wider than the room beside it", async () => {
    await subsTab(serveSubs());
    await screen.findByRole('heading', { name: 'Subscriptions' });
    vi.spyOn(within(rowOf(6)).getByRole('button', { name: '#6 Go Plus model' }), 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 128, left: window.innerWidth - 312, right: window.innerWidth - 200 });
    expect((await openModels()).style.maxWidth).toBe('300px');
  });
});

// ---- Add subscription (board E6) ----
const addDialog = async (s) => {
  await subsTab(s);
  await screen.findByRole('heading', { name: 'Subscriptions' });
  fireEvent.click(screen.getByRole('button', { name: '+ Add subscription' }));
  return screen.getByRole('dialog', { name: 'Add a subscription' });
};
const addGo = async (s, name = 'work-kimi') => {
  const d = await addDialog(s);
  fireEvent.click(within(d).getByRole('radio', { name: /OpenCode Go/ }));
  fireEvent.change(within(d).getByRole('textbox', { name: 'Name' }), { target: { value: name } });
  fireEvent.click(within(d).getByRole('button', { name: 'Continue' }));
  await within(d).findByText(KEY_FILE);
  return d;
};

describe('Add subscription', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('AC3 OpenCode Go named work-kimi shows its key path with Copy path, checking every 10 seconds', async () => {
    const s = serveSubs();
    const d = await addGo(s);
    expect(s.calls).toEqual([{ method: 'POST', url: '/api/subscriptions', body: { kind: 'opencode-go', name: 'work-kimi' } }]);
    expect(within(d).getByRole('button', { name: 'Copy path' })).toBeTruthy();
    await vi.waitFor(() => expect(text(d.querySelector('[data-key-check]'))).toMatch(/^Checking for the key every 10 seconds · last checked \d\d:\d\d:\d\d: no file yet$/));
    expect(s.get).toHaveBeenCalledWith('/api/subscriptions/8');
    expect(within(d).getByRole('button', { name: 'Add work-kimi' }).disabled).toBe(true);
  });

  it('AC4 once OpenCode accepts the key, the next check enables Add work-kimi', async () => {
    // The check's 10 s interval, run by hand: every other timer is the real one.
    const ticks = [];
    const real = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => (ms === 10_000 ? (ticks.push(fn), ticks.length) : real(fn, ms, ...rest)));
    let state = 'missing';
    const s = serveSubs({ key: () => (state === 'missing' ? { state, label: 'waiting for key', why: 'the key file x does not exist' } : { state, label: 'ready', why: null }) });
    const d = await addGo(s);
    await vi.waitFor(() => expect(d.querySelector('[data-key-check]').textContent).toContain('no file yet'));
    expect(within(d).getByRole('button', { name: 'Add work-kimi' }).disabled).toBe(true);
    expect(ticks.length).toBe(1);
    spy.mockRestore();
    state = 'accepted';
    await act(async () => { ticks[0](); });
    await vi.waitFor(() => expect(within(d).getByRole('button', { name: 'Add work-kimi' }).disabled).toBe(false));
    expect(within(d).getByText(/^OpenCode accepted the key/)).toBeTruthy();
  });

  it('AC5 Add work-kimi closes the dialog and the new subscription is last in the table, unused', async () => {
    const s = serveSubs({ key: () => ({ state: 'accepted', label: 'ready', why: null }) });
    const d = await addGo(s);
    const add = within(d).getByRole('button', { name: 'Add work-kimi' });
    await vi.waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    expect(screen.queryByRole('dialog')).toBe(null);
    await vi.waitFor(() => expect(document.querySelectorAll('[data-sub-row]').length).toBe(8));
    const last = [...document.querySelectorAll('[data-sub-row]')].at(-1);
    expect(last.getAttribute('data-sub-row')).toBe('8');
    expect([cells(last).includes('work-kimi'), text(last.querySelector('[data-model-select]')), text(last.querySelector('[data-work]'))]).toEqual([true, 'not set', 'Unused']);
    expect(screen.getByText('work-kimi is added, unused for coding and reviews.')).toBeTruthy();
  });

  it("AC6 a key OpenCode refuses says desk won't use it, and the dialog stays open", async () => {
    const s = serveSubs({ key: () => ({ state: 'refused', label: 'key refused', why: 'OpenCode answered 401: the key is not valid' }) });
    const d = await addGo(s);
    const alert = await within(d).findByRole('alert');
    expect(alert.textContent).toContain("OpenCode refused this key: desk won't use it");
    expect(alert.textContent).toContain('OpenCode answered 401: the key is not valid');
    expect(within(d).getByRole('button', { name: 'Add work-kimi' }).disabled).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Add a subscription' })).toBe(d);
  });

  it('a name desk refuses shows its text, and nothing is checked', async () => {
    const s = serveSubs({ add: (b) => (b.name === 'work kimi' ? { error: { code: 'name', message: 'name is letters, digits, dots, dashes and underscores, starting with a letter or digit.' } }
      : { exit: 1, stdout: '', stderr: 'subscription: work-kimi is already a subscription\n' }) });
    const d = await addDialog(s);
    fireEvent.click(within(d).getByRole('radio', { name: /OpenCode Go/ }));
    expect(within(d).getByRole('button', { name: 'Continue' }).disabled).toBe(true);
    fireEvent.change(within(d).getByRole('textbox', { name: 'Name' }), { target: { value: 'work kimi' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Continue' }));
    expect((await within(d).findByRole('alert')).textContent).toBe("Couldn't add work kiminame is letters, digits, dots, dashes and underscores, starting with a letter or digit.");
    fireEvent.change(within(d).getByRole('textbox', { name: 'Name' }), { target: { value: 'work-kimi' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Continue' }));
    await vi.waitFor(() => expect(within(d).getByRole('alert').textContent).toContain('work-kimi is already a subscription'));
    expect(s.get).not.toHaveBeenCalledWith('/api/subscriptions/8');
  });

  it('AC7 Claude shows the sign-in command to paste in place of the key steps', async () => {
    const s = serveSubs();
    const take = s.get.getMockImplementation();
    s.get.mockImplementation(async (url, init) => (url === '/api/logins'
      ? jsonOf({ name: 'login-6', folder: '~/.claude-logins/login-6', command: 'CLAUDE_CONFIG_DIR=~/.claude-logins/login-6 claude', then: '/login', opened: true, wait_ms: 600000 })
      : take(url, init)));
    const d = await addDialog(s);
    fireEvent.click(within(d).getByRole('radio', { name: /Claude/ }));
    expect(await within(d).findByText('CLAUDE_CONFIG_DIR=~/.claude-logins/login-6 claude')).toBeTruthy();
    expect(within(d).getByText('Run this in Terminal, then type /login in Claude Code')).toBeTruthy();
    expect(within(d).queryByText(/Save it on its own/)).toBe(null);
    expect(within(d).queryByRole('textbox', { name: 'Name' })).toBe(null);
  });

  it('AC7 Codex is named, then shows its sign-in command and waits for it', async () => {
    const s = serveSubs();
    const take = s.get.getMockImplementation();
    const adds = [];
    s.get.mockImplementation(async (url, init) => {
      if (url !== '/api/logins') return take(url, init);
      const b = JSON.parse(init.body);
      adds.push(b);
      if (b.op === 'check') return jsonOf({ name: 'login-2', folder: '~/.codex-logins/login-2', state: 'waiting', since: 0 });
      return jsonOf({ name: 'login-2', folder: '~/.codex-logins/login-2', command: 'CODEX_HOME=~/.codex-logins/login-2 codex login', then: null, opened: true, wait_ms: 600000 });
    });
    const d = await addDialog(s);
    fireEvent.click(within(d).getByRole('radio', { name: /Codex/ }));
    expect(adds).toEqual([]);
    fireEvent.change(within(d).getByRole('textbox', { name: 'Name' }), { target: { value: 'work-codex' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Continue' }));
    expect(await within(d).findByText('CODEX_HOME=~/.codex-logins/login-2 codex login')).toBeTruthy();
    expect(within(d).getByText('Run this in Terminal and sign in')).toBeTruthy();
    expect(within(d).getByText('Waiting for you to sign in…')).toBeTruthy();
    expect(adds).toEqual([{ op: 'add', tool: 'codex', name: 'work-codex' }]);
    expect(within(d).queryByText(/Save it on its own/)).toBe(null);
    expect(within(d).queryByText('desk-q')).toBe(null);
    expect(within(d).getByRole('radio', { name: /Claude/ }).disabled).toBe(true);
  });
});

// ---- a Vercel Token Pass subscription: its credit row, its models and its add ----
const CREDIT = { remaining_usd: 145.16, granted_usd: 200, resets_at: '2027-01-17T00:00:00.000Z', why: null };
const tpRow = (more = {}) => row(8, TP, 'team-pass', { model: `${TP}/moonshotai/kimi-k3`, credit: CREDIT,
  reading: { five_hour: null, seven_day: null, monthly: null, none: ['five_hour', 'seven_day'], why: null }, ...more });
const TP_MODELS = () => jsonOf({ subscription: 8, models: [{ model: `${TP}/zai/glm-5.3`, benched: false, current: false }, { model: `${TP}/moonshotai/kimi-k3`, benched: false, current: true }] });
const TP_KEY_FILE = '~/.config/desk/vercel-token-pass-logins/team-pass.key';
const addTokenPass = async (s) => {
  const d = await addDialog(s);
  fireEvent.click(within(d).getByRole('radio', { name: /Vercel Token Pass/ }));
  fireEvent.change(within(d).getByRole('textbox', { name: 'Name' }), { target: { value: 'team-pass' } });
  fireEvent.click(within(d).getByRole('button', { name: 'Continue' }));
  await within(d).findByText(TP_KEY_FILE);
  return d;
};

describe('a Vercel Token Pass subscription', () => {
  const said = (n) => ['[data-place]', '[data-scope]', '[data-allowance]', '[data-figures]', '[data-next]'].map((q) => { const el = rowOf(n).querySelector(q); return el && text(el); });

  it('AC1 its row shows the dollars left as its allowance and the day they reset as its next check', async () => {
    await subsTab(serveSubs({ rows: [...apiRows(), tpRow()] }));
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(said(8)).toEqual(['#8 Token Pass', 'Vercel Token Passkimi-k3', 'Included', '$145.16 left', 'Resets 17 Jan']);
    expect(rowOf(8).querySelector('[data-model-select]').getAttribute('title')).toBe('moonshotai/kimi-k3');
    expect(text(document.querySelector('[data-token-pass-note]'))).toBe("Token Pass codes with any of its featured models. Its allowance is the credit left on the team's Token Pass, and its next check the day that resets, as Vercel reports them.");
  });

  it('AC1 the Usage tab and its own page list the credit as its one limit, held under the reserve desk keeps', async () => {
    const credit = (remaining_usd) => ({ credit: { ...CREDIT, remaining_usd } });
    const windows = () => [...document.querySelectorAll('[data-window^="8 "]')].map((r) => [...r.children].map(text));
    for (const [left, word, reported, decision] of [[145.16, 'Included', '$145.16 left resets 17 Jan', 'Room left'], [12, 'Tight', '$12.00 left resets 17 Jan', 'Tight'],
      [4.99, 'Exhausted', '$4.99 left resets 17 Jan', 'Hold until 17 Jan'], [null, 'Not read', 'Unknown resets 17 Jan', 'Hold until it can be read']]) {
      await usageTab(serveSubs({ rows: [...apiRows(), tpRow(credit(left))] }));
      expect(windows()).toEqual([['#8 Token Pass', 'Month', reported, decision]]);
      cleanup();
      accountPage({ ...tpRow(credit(left)), pool: 8, shared_with: [], routes: [] }, { n: 8 });
      await screen.findByRole('heading', { name: '#8 Token Pass' });
      expect(text(document.querySelector('[data-account-title]').nextSibling)).toBe(word);
      expect(windows()).toEqual([['Month', reported, decision]]);
      cleanup();
    }
  });

  it('the reserve its figures go by is the one desk starts a worker by', async () => {
    const { CREDIT_RESERVE_USD: desks } = await import('../../bin/token-pass-usage.mjs');
    expect(CREDIT_RESERVE_USD).toBe(desks);
  });

  it('another owner\'s has no model select and none of its credit', async () => {
    await subsTab(serveSubs({ rows: [...apiRows(), { ...RESTRICTED, n: 8, kind: TP, plan_label: 'Vercel Token Pass', pool: 8 }] }));
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(said(8)).toEqual(['#8 Vercel Token Pass', 'Vercel Token Pass', 'Restricted', null, 'Not shown']);
    expect(rowOf(8).querySelector('[data-model-select]')).toBe(null);
  });

  it('AC5 credit Vercel cannot read says unknown, never $0, and a key it refused says why on hover', async () => {
    await subsTab(serveSubs({ rows: [...apiRows(), tpRow({ credit: { ...CREDIT, remaining_usd: null } }),
      { ...tpRow({ credit: { remaining_usd: null, granted_usd: null, resets_at: null, why: 'Vercel answered 401: the key is not valid' } }), n: 9, name: 'old-pass' }] }));
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(said(8).slice(2)).toEqual(['Not read', 'credit unknown', 'Resets 17 Jan']);
    expect(said(9).slice(2)).toEqual(['Not read', 'credit unknown', 'Check before use']);
    expect(rowOf(9).querySelector('[data-figures]').getAttribute('title')).toBe("desk couldn't read the credit: Vercel answered 401: the key is not valid");
    expect(text(rowOf(8))).not.toContain('$0');
  });

  it('AC4 its model menu lists the featured models, every one choosable, and choosing one sets it', async () => {
    const s = serveSubs({ rows: [...apiRows(), tpRow()], models: (url) => (url === '/api/subscriptions/8/models' ? TP_MODELS() : jsonOf({ subscription: 6, models: MODELS() })) });
    await subsTab(s);
    await screen.findByRole('heading', { name: 'Subscriptions' });
    const menu = await openModels(8, '#8 Token Pass');
    await within(menu).findByRole('menuitem', { name: /glm-5\.3/ });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.firstChild.textContent)).toEqual(['zai/glm-5.3', 'moonshotai/kimi-k3']);
    expect(items.map((i) => i.disabled)).toEqual([false, false]);
    expect(within(menu).queryByText(/benched/i)).toBe(null);
    fireEvent.click(items[0]);
    await vi.waitFor(() => expect(text(rowOf(8).querySelector('[data-model-select]'))).toBe('glm-5.3'));
    expect(s.calls).toEqual([{ method: 'PUT', url: '/api/subscriptions/8/model', body: { model: `${TP}/zai/glm-5.3`, kind: TP, name: 'team-pass' } }]);
    expect(screen.getByText('#8 Token Pass now codes with zai/glm-5.3. Running workers finish on moonshotai/kimi-k3; new workers use zai/glm-5.3.')).toBeTruthy();
  });

  it('AC2 named, it says how to make the key and where to save it, and Add team-pass adds it to the list', async () => {
    const s = serveSubs({ add: () => ({ exit: 0, stdout: '#8 vercel-token-pass team-pass: added\n', stderr: '', n: 8, key_file: TP_KEY_FILE }) });
    const d = await addTokenPass(s);
    expect(within(d).getByText('vercel ai-gateway api-keys create --token-pass')).toBeTruthy();
    expect(within(d).getByRole('button', { name: 'Copy command' })).toBeTruthy();
    expect(within(d).getByRole('link', { name: 'Token Pass' }).getAttribute('href')).toBe('https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Ftoken-pass&title=Go+to+Token+Pass');
    expect(within(d).getByRole('radio', { name: /OpenCode Go/ }).disabled).toBe(true);
    fireEvent.click(within(d).getByRole('button', { name: 'Add team-pass' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBe(null));
    await vi.waitFor(() => expect(document.querySelectorAll('[data-sub-row]').length).toBe(8));
    expect([cells(rowOf(8)).includes('team-pass'), text(rowOf(8).querySelector('[data-model-select]')), text(rowOf(8).querySelector('[data-work]'))]).toEqual([true, 'not set', 'Unused']);
    expect(screen.getByText('team-pass is added, unused for coding and reviews.')).toBeTruthy();
    expect(s.calls).toEqual([{ method: 'POST', url: '/api/subscriptions/key-file', body: { kind: TP, name: 'team-pass' } }, { method: 'POST', url: '/api/subscriptions', body: { kind: TP, name: 'team-pass' } }]);
  });

  it('AC3 a key Vercel refuses, or a team with no Token Pass, says why, adds nothing and leaves the dialog open', async () => {
    let why = 'Vercel answered 401: the key is not valid';
    const s = serveSubs({ add: () => ({ exit: 4, stdout: '', stderr: `desk-env subscription add: ${why}; nothing changed\n` }) });
    const d = await addTokenPass(s);
    fireEvent.click(within(d).getByRole('button', { name: 'Add team-pass' }));
    const alert = await within(d).findByRole('alert');
    expect(alert.textContent).toBe("Couldn't add team-passdesk-env subscription add: Vercel answered 401: the key is not valid; nothing changed");
    why = 'the team has no active Token Pass';
    fireEvent.click(within(d).getByRole('button', { name: 'Add team-pass' }));
    await vi.waitFor(() => expect(within(d).getByRole('alert').textContent).toContain('the team has no active Token Pass'));
    expect(screen.getByRole('dialog', { name: 'Add a subscription' })).toBe(d);
    expect(document.querySelectorAll('[data-sub-row]').length).toBe(7);
  });

  it('a name desk refuses before the key is asked for shows its text, and no key path', async () => {
    const s = serveSubs({ keyFile: () => jsonOf({ error: { code: 'name', message: 'there is already a Vercel Token Pass subscription named team-pass.' } }, 409) });
    const d = await addDialog(s);
    fireEvent.click(within(d).getByRole('radio', { name: /Vercel Token Pass/ }));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Name' }), { target: { value: 'team-pass' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Continue' }));
    expect((await within(d).findByRole('alert')).textContent).toBe("Couldn't add team-passthere is already a Vercel Token Pass subscription named team-pass.");
    expect(within(d).queryByText(TP_KEY_FILE)).toBe(null);
    expect(within(d).getByRole('textbox', { name: 'Name' }).disabled).toBe(false);
  });
});
