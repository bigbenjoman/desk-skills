import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Usage } from './usage.jsx';
import { level, paceOf, step, usageBadge } from './usage-figures.js';
import { fallbackChain, stubServer } from './test-server.js';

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
// A repo row's "Runs on" cell as it reads, without the subscription menu laid over it.
const runsOnText = (row) => { const c = row.children[1].cloneNode(true); c.querySelectorAll('select, [aria-hidden]').forEach((n) => n.remove()); return c.textContent; };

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
  it('AC1 the hero names the default, its 7-day use, reset, pace and Watch', () => {
    draw(subscriptions());
    const hero = document.querySelector('[data-hero]');
    expect(within(hero).getByRole('heading').textContent).toBe('Claude ben@studia.example (default) · 7d 88% · resets Tue 08:00');
    expect(hero.querySelector('[data-pace]').textContent).toBe('At this pace: 100% Mon 14:00, 18 h before reset.');
    expect(within(hero).getByText('Watch')).toBeTruthy();
  });

  it('DS-1851 a newer reading draws the hero line and the probe stamp afresh, so nothing in them moves along', () => {
    const { rerender } = draw(subscriptions({ d7: 9, at: NOW - 60 * MIN }));
    const parts = () => ['[data-hero-line]', '[data-stamp]'].map((q) => document.querySelector(q));
    const before = parts();
    rerender(<Usage snapshot={snapshotOf(subscriptions({ d7: 12 }))} path="/usage" get={noWrite} />);
    expect(parts().every(Boolean)).toBe(true);
    expect(before.map((e) => e.isConnected)).toEqual([false, false]);
  });

  it('DS-1851 the cards under the usage are drawn afresh as what is over them changes its height, and stay when it does not', () => {
    const at = (subs) => <Usage snapshot={snapshotOf(subs)} path="/usage" get={noWrite} />;
    const spend = () => document.querySelector('[data-spend]');
    const { rerender } = render(at({ error: 'it is locked' }));
    const failed = spend();
    rerender(at(subscriptions()));
    const read = spend();
    expect([read === failed, failed.isConnected]).toEqual([false, false]);
    rerender(at(subscriptions({ d7: 90 })));
    expect(spend()).toBe(read);
    rerender(at({ error: 'it is locked' }));
    expect(read.isConnected).toBe(false);
    const again = spend();
    rerender(at(null));
    expect(again.isConnected).toBe(false);
  });

  it('DS-1851 a subscription card draws its badge afresh when it says something new', () => {
    const { rerender } = draw(subscriptions());
    const rule = () => document.querySelector('[data-sub="work-2"] [data-rule]');
    const was = rule();
    const subs = subscriptions();
    subs.claude[1] = { ...subs.claude[1], badge: 'Unused', pinned: [] };
    rerender(<Usage snapshot={snapshotOf(subs)} path="/usage" get={noWrite} />);
    expect(rule().textContent).toBe('Unused');
    expect(was.isConnected).toBe(false);
  });

  it('DS-1851 with no 7-day reading yet, the hero holds the height of the figure and bar to come', () => {
    const subs = subscriptions();
    subs.claude[0].reading = null;
    draw(subs);
    expect(screen.getByText(/^No 7-day reading yet/).className).toContain('min-h-19');
  });

  it("DS-1851 a card's middle button is as wide whether it turns the subscription off, on or to unused", () => {
    const wide = (name) => within(screen.getByRole('article', { name })).getByRole('button', { name: /^(Turn off|Turn on|Set to unused)$/ });
    draw(subscriptions());
    const [on, off] = [wide('ops@studia.example'), wide('ben@personal.example')];
    expect([on.textContent, off.textContent]).toEqual(['Turn off', 'Set to unused']);
    expect(on.className).toBe(off.className);
    expect(on.className).toContain('min-w-28');
    expect(document.querySelector('[data-actions]').className).toContain('@max-[20rem]:min-h-16');
  });

  it("DS-1851 the line under Subscriptions and each card's note keep two lines, whole in their tooltips, however long they are", () => {
    draw(subscriptions());
    const line = screen.getByText(/^Each repo runs on this computer's default/);
    const notes = [...document.querySelectorAll('[data-note]')];
    expect(notes.length).toBe(4);
    for (const p of [line, ...notes]) {
      expect(p.className).toContain('line-clamp-2 h-[2lh]');
      expect(p.title).toBe(p.textContent);
    }
  });

  it('AC2 lists each repo with its subscription, and ops@studia.example reads Pinned · 2 repos', () => {
    draw(subscriptions());
    const card = screen.getByRole('article', { name: 'ops@studia.example' });
    expect(within(card).getByText('Pinned · 2 repos')).toBeTruthy();
    expect(within(card).getByText('Pinned by studia-web and ai-agents')).toBeTruthy();
    const runs = (name) => runsOnText(document.querySelector(`[data-repo="${name}"]`));
    expect([runs('studia-web'), runs('ai-agents'), runs('desk-skills')]).toEqual(['ops@studia.example', 'ops@studia.example', 'Default (ben@studia.example)']);
  });

  it('AC3 a repo waiting for its subscription\'s reset says so, with its ready tickets and start', () => {
    draw(subscriptions({ d7: 100, limited: true }));
    expect(document.querySelector('[data-wait="desk-skills"]').textContent).toBe("desk-skills waits for ben@studia.example's 7-day reset · 12 ready · starts Tue 08:00");
  });

  it('AC4 no standby, rotation or most-room word appears', () => {
    draw(subscriptions({ d7: 100, limited: true }));
    expect(document.body.textContent).not.toMatch(/standby|rotation|most room/i);
    cleanup();
    draw(subscriptions());
    expect(document.body.textContent).not.toMatch(/standby|rotation|most room/i);
  });

  it('AC5 a repo pinned to an account no subscription here is signed in to cannot start work', () => {
    draw(subscriptions());
    expect(document.querySelector('[data-unknown="studia-reports"]').textContent)
      .toBe("✕ No subscription on this computer is signed in to old@studia.example, so studia-reports can't start work. Pick another subscription for it, or add one signed in to that account.Add subscription");
  });

  it('a repo pinned to an account only a subscription set off is signed in to says to turn it back on', () => {
    const subs = subscriptions();
    subs.repos[2] = { ...subs.repos[2], email: 'ben@personal.example', off: 'work-3' };
    draw(subs);
    expect(document.querySelector('[data-unknown="studia-reports"]').textContent)
      .toBe("✕ The subscription on this computer signed in to ben@personal.example, work-3, is off, so studia-reports can't start work. Turn work-3 back on, or pick another subscription for it.");
  });

  it('a repo whose Subscription row could not be read shows a dash, and no alert naming an account', () => {
    const subs = subscriptions();
    subs.repos.push(repo('studia-new', null, { source: null, known: false, unread: true, off: null }));
    draw(subs);
    const row = document.querySelector('[data-repo="studia-new"]');
    expect(runsOnText(row)).toBe('—');
    expect(row.children[3].textContent).toBe('nothing running');
    expect(document.querySelector('[data-unknown="studia-new"]')).toBe(null);
    expect(document.body.textContent).not.toMatch(/null/);
    expect(screen.getAllByRole('alert').map((a) => a.getAttribute('data-unknown'))).toEqual(['studia-reports']);
  });

  it('a repo on the default with no default at all is told to set one, not to turn it back on', () => {
    const subs = subscriptions();
    subs.claude = subs.claude.slice(1);
    subs.repos = subs.repos.map((r) => (r.source === 'default' ? { ...r, known: false } : r));
    draw(subs);
    expect(document.querySelector('[data-unknown="desk-skills"]').textContent)
      .toBe("✕ This computer has no default Claude subscription, so desk-skills can't start work. Set one, or pick another subscription for it.");
  });

  it('AC6 at its limit the hero bar is full and says repos wait until the reset', () => {
    draw(subscriptions({ d7: 100, limited: true }));
    const hero = document.querySelector('[data-hero]');
    expect(hero.querySelector('[data-limit]').textContent).toBe("Limit reached. Repos on ben@studia.example wait until Tue 08:00. desk doesn't move them.");
    expect(within(hero).getByRole('meter', { name: '7-day window 100%' }).getAttribute('aria-valuenow')).toBe('100');
    expect(within(hero).getByText('Limit reached')).toBeTruthy();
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

  it('an off default keeps its Default badge, says it is off, and the repos on the default cannot start work', () => {
    const subs = subscriptions();
    subs.claude[0] = { ...subs.claude[0], off: true };
    subs.repos = subs.repos.map((r) => (r.source === 'default' ? { ...r, known: false } : r));
    draw(subs);
    // The Claude card: the Codex default is signed in to the same account, and its grid comes after.
    const card = screen.getAllByRole('article', { name: 'ben@studia.example' })[0];
    expect(card.getAttribute('data-sub')).toBe('default');
    expect(within(card).getByText('Default')).toBeTruthy();
    expect(within(card).getByText("Off: desk won't pick it for new work.")).toBeTruthy();
    expect(document.querySelector('[data-hero]').textContent)
      .toBe("This computer's default Claude subscription, ben@studia.example, is off, so repos that aren't pinned can't start work.");
    expect(document.querySelector('[data-unknown="desk-skills"]').textContent)
      .toBe("✕ This computer's default Claude subscription is off, so desk-skills can't start work. Turn it back on, or pick another subscription for it.");
    expect(document.querySelector('[data-stamp]').textContent).toBe('Checked 19:59 · next 20:04');
  });

  it('a stored Claude fallback row is one more subscription: no Fallback badge, and no fallback copy', () => {
    draw(subscriptions({ d7: 100, limited: true, fallback: true }));
    const fbCard = screen.getByRole('article', { name: 'spare@studia.example' });
    expect(within(fbCard).queryByText('Fallback')).toBe(null);
    expect(within(fbCard).getByText('No repo runs on it.')).toBeTruthy();
    expect(runsOnText(document.querySelector('[data-repo="desk-skills"]'))).toBe('Default (ben@studia.example)');
    expect(document.querySelector('[data-limit]').textContent).toBe("Limit reached. Repos on ben@studia.example wait until Tue 08:00. desk doesn't move them.");
    expect(document.body.textContent).not.toMatch(/the fallback|new local work/);
    cleanup();
    render(<Usage snapshot={{ ...snapshotOf(subscriptions({ d7: 100, limited: true })), fallback_chain: CHAIN() }} path="/usage" get={noWrite} />);
    expect(document.querySelector('[data-limit]').textContent).toBe('Limit reached. It resets Tue 08:00.');
  });

  it('AC9 the Usage tab says in one line where new coding work goes when Claude is full', () => {
    const line = () => screen.getByRole('heading', { name: 'Subscriptions' }).nextElementSibling.textContent;
    const with_ = (chain) => render(<Usage snapshot={{ ...snapshotOf(subscriptions()), fallback_chain: chain }} path="/usage" get={noWrite} />);
    draw(subscriptions());
    expect(line()).toBe("Each repo runs on this computer's default, or on the one it's pinned to. desk never switches subscriptions on its own.");
    cleanup();
    with_(CHAIN());
    expect(line()).toBe("Each repo runs on this computer's default, or on the one it's pinned to. When Claude is full, new coding work moves to OpenCode Go, then Codex.");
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

  it('subscriptions the server could not read say so, and draw no figures', () => {
    draw({ error: 'subscriptions.json: Unexpected token' });
    expect(document.querySelector('[data-subs-error]').textContent).toBe("desk couldn't read this computer's subscriptions: subscriptions.json: Unexpected token");
    expect(document.querySelector('[data-hero]')).toBe(null);
    expect(document.querySelector('[data-stamp]')).toBe(null);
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
      return r ? jsonOf({ ...r, key: key(), key_file: KEY_FILE }) : jsonOf({ error: { code: 'subscription', message: `There is no subscription #${one[1]}.` } }, 404);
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
    expect([...document.querySelectorAll('table')[0].querySelectorAll('th')].map((h) => h.textContent).filter(Boolean))
      .toEqual(['#', 'Subscription', 'Plan', 'Model', 'Coding', 'Reviews', '5 hour', '7 day', 'Month', 'Workers', 'Actions']);
    expect(document.querySelectorAll('[data-sub-row]').length).toBe(7);
    expect(cells(rowOf(6))).toBe('6 opencode-go@studia.example Go Plus kimi-k3.1-pro All repos — 9% 23:10 22% Mon 06:00 13% 23 Dec 6 ⋯');
    expect(cells(rowOf(2))).toContain('1 repo');
    expect(cells(rowOf(1))).toContain('Claude Ultra n/a — — n/a 25% Tue 08:00 n/a');
    expect(cells(rowOf(7))).toContain('Go kimi-k3.1-pro');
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
    expect(text(rowOf(5))).toContain("desk won't use it until you sign it back in");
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
    expect(text(rowOf(1).querySelector('[data-model]'))).toBe('n/a');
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
    expect(cells(last)).toContain('work-kimi Go not set — —');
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
  it('AC1 its row shows the dollars left and the reset day in the Month column, with 5 hour and 7 day n/a', async () => {
    await subsTab(serveSubs({ rows: [...apiRows(), tpRow()] }));
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(cells(rowOf(8))).toBe('8 team-pass@studia.example Token Pass kimi-k3 — — n/a n/a $145.16 left · resets 17 Jan ⋯');
    expect(rowOf(8).querySelector('[data-model-select]').getAttribute('title')).toBe('moonshotai/kimi-k3');
    // The day is on a line of its own: the Month column is a fixed width the two don't fit on one line.
    expect(text(rowOf(8).querySelector('[data-credit] .block'))).toBe('resets 17 Jan');
    expect(text(document.querySelector('[data-token-pass-note]'))).toBe("Token Pass codes with any of its featured models. Its Month column is the credit left on the team's Token Pass and the day it resets, as Vercel reports it.");
  });

  it('AC5 credit Vercel cannot read says unknown, never $0, and a key it refused says why on hover', async () => {
    await subsTab(serveSubs({ rows: [...apiRows(), tpRow({ credit: { ...CREDIT, remaining_usd: null } }),
      { ...tpRow({ credit: { remaining_usd: null, granted_usd: null, resets_at: null, why: 'Vercel answered 401: the key is not valid' } }), n: 9, name: 'old-pass' }] }));
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(text(rowOf(8).querySelector('[data-credit]'))).toBe('credit unknown · resets 17 Jan');
    expect(text(rowOf(9).querySelector('[data-credit]'))).toBe('credit unknown');
    expect(rowOf(9).querySelector('[data-credit]').getAttribute('title')).toBe("desk couldn't read the credit: Vercel answered 401: the key is not valid");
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
    expect(cells(rowOf(8))).toContain('team-pass Token Pass not set — —');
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
