import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { Usage } from './usage.jsx';
import { level, paceOf, step, usageBadge } from './usage-figures.js';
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

  it('draws the Usage and Bills tabs, Usage the current one at /usage', () => {
    draw(subscriptions());
    const nav = within(screen.getByRole('navigation', { name: 'Usage & costs' }));
    expect(nav.getAllByRole('button').map((b) => b.textContent)).toEqual(['Usage', 'Bills']);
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

  it('with new local work moved to the fallback, repos following the default run on it, and nothing says desk never switches', () => {
    draw(subscriptions({ d7: 100, limited: true, fallback: true }));
    const fbCard = screen.getByRole('article', { name: 'spare@studia.example' });
    expect(within(fbCard).getByText('Fallback')).toBeTruthy();
    expect(within(fbCard).getByText("The default is full, so new local work of repos that aren't pinned starts here until it has room.")).toBeTruthy();
    const defCard = screen.getAllByRole('article', { name: 'ben@studia.example' })[0];
    expect(within(defCard).getByText("Full: new local work of repos that aren't pinned starts on spare@studia.example, the fallback, until it has room.")).toBeTruthy();
    const row = document.querySelector('[data-repo="desk-skills"]');
    expect(runsOnText(row)).toBe('Fallback (spare@studia.example) for new local work');
    expect(row.children[2].textContent).toBe('20%');
    expect(document.querySelector('[data-wait="desk-skills"]')).toBe(null);
    expect(document.querySelector('[data-limit]').textContent).toBe('Limit reached. Until Tue 08:00, new local work of repos that follow the default starts on spare@studia.example, the fallback.');
    expect(document.body.textContent).not.toMatch(/never switches/);
    expect(document.querySelector('[data-hero]').textContent).toContain('spare@studia.example · Fallback · 7d 20%');
  });

  it('a fallback the pass did not move work to (held: signed out, say) leaves the repos waiting for the default', () => {
    draw(subscriptions({ d7: 100, limited: true, fallback: true, moved: false }));
    expect(runsOnText(document.querySelector('[data-repo="desk-skills"]'))).toBe('Default (ben@studia.example)');
    expect(document.querySelector('[data-wait="desk-skills"]').textContent).toBe("desk-skills waits for ben@studia.example's 7-day reset · 12 ready · starts Tue 08:00");
    expect(document.querySelector('[data-limit]').textContent).toBe("Limit reached. Repos on ben@studia.example wait until Tue 08:00. desk doesn't move them.");
    const fbCard = screen.getByRole('article', { name: 'spare@studia.example' });
    // No switch recorded says nothing about why (a held pass, no pass yet and every repo pinned look
    // alike), so the card states the rule, never that desk couldn't use the fallback.
    expect(within(fbCard).getByText("New local work of repos that aren't pinned starts here while the default is full, when desk can use it.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/couldn't start new work/);
  });

  it('new local work moved at the pacing headroom says the default is past it, never that it is full', () => {
    draw(subscriptions({ fallback: true, moved: true }));
    expect(document.querySelector('[data-limit]')).toBe(null);
    expect(document.querySelector('[data-fallback]').textContent)
      .toBe('The default is past its usage pacing headroom, so new local work of repos that follow it starts on spare@studia.example, the fallback, until the default is back under it.');
    const defCard = screen.getAllByRole('article', { name: 'ben@studia.example' })[0];
    expect(within(defCard).getByText("Past its usage pacing headroom: new local work of repos that aren't pinned starts on spare@studia.example, the fallback, until it's back under it.")).toBeTruthy();
    const fbCard = screen.getByRole('article', { name: 'spare@studia.example' });
    expect(within(fbCard).getByText("The default is past its usage pacing headroom, so new local work of repos that aren't pinned starts here until it's back under it.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/The default is full|Full: new local work/);
  });

  it('new local work moved at the switch share keeps the default\'s real figure and says it is past the switch, never Limit reached', () => {
    draw(subscriptions({ d7: 82, fallback: true, moved: true, why: 'share' }));
    expect(document.querySelector('[data-limit]')).toBe(null);
    expect(document.querySelector('[data-hero-line]').textContent).toContain('7d 82%');
    expect(document.querySelector('[data-fallback]').textContent)
      .toBe('The default is past the share where desk switches to the fallback, so new local work of repos that follow it starts on spare@studia.example, the fallback, until the default is back under it.');
    const defCard = screen.getAllByRole('article', { name: 'ben@studia.example' })[0];
    expect(within(defCard).getByText("Past the switch to the fallback: new local work of repos that aren't pinned starts on spare@studia.example, the fallback, until it's back under it.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Limit reached|The default is full|Full: new local work/);
  });

  it('a moved repo whose fallback is full too waits for the default when its limit lifts first, and says it goes back', () => {
    const subs = subscriptions({ d7: 100, limited: true, fallback: true });
    subs.waiting = [{ email: 'ben@studia.example', name: 'default', type: 'five_hour', at: H5, repos: [{ name: 'desk-skills', ready: 12 }], back: true, via: 'spare@studia.example' }];
    draw(subs);
    expect(document.querySelector('[data-wait="desk-skills"]').textContent)
      .toBe("desk-skills waits for ben@studia.example's 5-hour reset, as spare@studia.example, the fallback, is full too · 12 ready · starts back on the default Sun 23:10");
    cleanup();
    // A back wait on the default's 7-day limit: the row's 7-day % is still the fallback's own.
    subs.waiting = [{ ...subs.waiting[0], type: 'seven_day', at: RESET }];
    draw(subs);
    expect(document.querySelector('[data-repo="desk-skills"]').children[2].textContent).toBe('20%');
  });

  it('a fallback not in use says when work would start on it, and the repos stay on the default', () => {
    draw(subscriptions({ fallback: true }));
    const fbCard = screen.getByRole('article', { name: 'spare@studia.example' });
    expect(within(fbCard).getByText("New local work of repos that aren't pinned starts here while the default is full, when desk can use it.")).toBeTruthy();
    expect(runsOnText(document.querySelector('[data-repo="desk-skills"]'))).toBe('Default (ben@studia.example)');
    expect(document.querySelector('[data-fallback]')).toBe(null);
    expect(screen.getByRole('heading', { name: 'Subscriptions' }).nextElementSibling.textContent)
      .toBe("Each repo runs on this computer's default, or on the one it's pinned to. While the default is full, new local work of the repos that follow it starts on spare@studia.example, the fallback, when desk can use it.");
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

  it('a moved repo going back to the default when its limit lifts first says so, and that the fallback is full too', async () => {
    const subs = subscriptions({ d7: 100, limited: true, fallback: true });
    subs.waiting = [{ email: 'ben@studia.example', name: 'default', type: 'seven_day', at: RESET, repos: [{ name: 'desk-skills', ready: 12 }], back: true, via: 'spare@studia.example' }];
    await open(subs);
    expect(banner(`limit default back seven_day ${RESET}`).textContent).toContain('ben@studia.example has reached its 7-day limit, and spare@studia.example, the fallback, is full too. desk-skills waits until Tue 08:00, then new work starts back on ben@studia.example.');
  });

  it('moved repos going back to the default at different lifts each get a banner of their own', async () => {
    const subs = subscriptions({ d7: 100, limited: true, fallback: true });
    const back = { email: 'ben@studia.example', name: 'default', type: 'seven_day', back: true, via: 'spare@studia.example' };
    subs.waiting = [{ ...back, at: RESET - 3600000, repos: [{ name: 'desk-skills', ready: 12 }] }, { ...back, at: RESET, repos: [{ name: 'studia-zendesk', ready: 2 }] }];
    await open(subs);
    const ids = [...document.querySelectorAll('[data-banner^="limit default back"]')].map((b) => b.getAttribute('data-banner'));
    expect(ids).toEqual([`limit default back seven_day ${RESET - 3600000}`, `limit default back seven_day ${RESET}`]);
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
