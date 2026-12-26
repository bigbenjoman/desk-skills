import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BillsTab, Budgets, ByCaller, NO_HISTORY, TokensCard, TopTickets, UNKNOWN_TIP, UNPRICED_TIP, mtok, wall } from './costs.jsx';
import { json } from './test-server.js';
import { TicketPage } from './ticket.jsx';
import { Usage } from './usage.jsx';

// The server's reads as desk-ui.mjs gives them (token-log.mjs ticketRounds and tokensView,
// desk-q-model.mjs billsJson), for DS-606's two recorded rounds and the cost cache holding 1 to 14 November.
const SLUG = 'bigbenjoman__desk-skills';
const SNAP = { at: new Date(2026, 10, 15, 10, 8).toISOString(), repos: [{ id: SLUG, slug: SLUG, name: 'desk-skills', jira_browse: 'https://jira.example.net/browse/' }] };
const DS606 = { key: 'DS-606', repo: 'desk-skills', state: 'done', group: 'done', title: 'desk-q: the cost screens', pr: null, schedule: [], files: [], behind: [], worker: {} };
const tokens = (cache_read, cache_write, input, output) => ({ cache_read, cache_write, input, output });
const round = (n, t, usd, ms, model = 'claude-opus-5-5') => ({ round: n, batch: 'DS-691', session: `s${n}`, caller: 'worker', model, at: '2026-11-14T10:00:00Z',
  tokens: t, total: t ? t.cache_read + t.cache_write + t.input + t.output : null, hit: t ? t.cache_read / (t.cache_read + t.cache_write + t.input) : null, usd, ms });
const R1 = tokens(2700000, 220000, 140000, 40000), R2 = tokens(900000, 90000, 70000, 40000);
const total = (rs) => {
  const known = rs.filter((r) => r.tokens);
  const sum = (k) => known.reduce((n, r) => n + r.tokens[k], 0);
  const t = tokens(sum('cache_read'), sum('cache_write'), sum('input'), sum('output'));
  return { tokens: t, total: t.cache_read + t.cache_write + t.input + t.output, usd: known.reduce((n, r) => n + r.usd, 0), ms: known.reduce((n, r) => n + r.ms, 0), rounds: rs.length, unknown: rs.length - known.length };
};
const COST = (rounds) => ({ key: 'DS-606', rounds, total: total(rounds) });

function openCost(cost) {
  const get = vi.fn(async (url) => {
    if (url === `/api/repos/${SLUG}/tickets/DS-606`) return json(DS606);
    if (url === `/api/repos/${SLUG}/tickets/DS-606/cost`) return json(cost);
    return json({ error: { code: 'not_found', message: 'No such route.' } }, 404);
  });
  render(<TicketPage path="/t/desk-skills/DS-606/cost" go={vi.fn()} snapshot={SNAP} get={get} />);
  return get;
}

afterEach(cleanup);

describe('the Cost tab', () => {
  it('AC3: DS-606 with two recorded rounds reads its totals line and one row per round', async () => {
    openCost(COST([round(1, R1, 8.2, 6060000), round(2, R2, 3.2, 1980000)]));
    const totals = await screen.findByRole('group');
    expect(totals.getAttribute('aria-label')).toBe('Tokens 4.2M (3.6M cache read · 0.31M cache write · 0.21M input · 0.08M output) · Notional $11.40 · Wall 2h 14m');
    expect(within(totals).getByText('4.2M')).toBeTruthy();
    expect(within(totals).getByText('$11.40')).toBeTruthy();
    expect(within(totals).getByText('2h 14m')).toBeTruthy();
    const rows = document.querySelectorAll('[data-round]');
    expect([...rows].map((r) => [...r.cells].map((c) => c.textContent))).toEqual([
      ['Round 1', 'opus', '3.1M', '88%', '$8.20', '1h 41m'],
      ['Round 2', 'opus', '1.1M', '85%', '$3.20', '33m 00s'],
    ]);
    expect(screen.getByRole('button', { name: 'Cost' }).getAttribute('aria-current')).toBe('page');
  });

  it('AC4: a round whose log has no result line reads unknown, never $0.00, with its tooltip', async () => {
    openCost(COST([round(1, R1, 8.2, 6060000), round(2, null, null, null)]));
    const row = await screen.findByText('Round 2');
    const cells = [...row.closest('tr').cells];
    expect(cells.map((c) => c.textContent)).toEqual(['Round 2', 'opus', 'unknown', '—', 'unknown', '—']);
    for (const c of [cells[2], cells[4]]) expect(c.querySelector('[data-unknown]').getAttribute('title')).toBe(UNKNOWN_TIP);
    expect(document.body.textContent).not.toContain('$0.00');
    expect(screen.getByText('1 round of 2 ended without a result line, so the totals leave it out.')).toBeTruthy();
  });

  it('AC4: with every round unknown, the totals read unknown to a screen reader too, never $0.00', async () => {
    openCost(COST([round(1, null, null, null)]));
    const totals = await screen.findByRole('group');
    expect(totals.getAttribute('aria-label')).toBe('Tokens unknown · Notional unknown · Wall unknown');
    expect(document.body.innerHTML).not.toContain('$0.00');
  });

  it('a Codex round that left a patch keeps its cost in the total, which says so', async () => {
    openCost({ key: 'DS-606', rounds: [round(1, R1, 2, 6060000), round(2, null, 0.75, null)], total: { ...total([round(1, R1, 2, 6060000), round(2, null, null, null)]), usd: 2.75, usd_only: 1, unpriced: 0 } });
    expect(within(await screen.findByRole('group')).getByText('$2.75')).toBeTruthy();
    expect(screen.getByText('1 round of 2 ended without a result line, so the totals leave it out except the cost of 1 Codex round.')).toBeTruthy();
    cleanup();
    openCost({ key: 'DS-606', rounds: [round(1, null, 0.75, null)], total: { ...total([round(1, null, null, null)]), usd: 0.75, usd_only: 1, unpriced: 0 } });
    expect((await screen.findByRole('group')).getAttribute('aria-label')).toBe('Tokens unknown · Notional $0.75 · Wall unknown');
  });

  it('a Codex round with no known cost never reads $0.00, and a total without it says so', async () => {
    const failed = round(2, tokens(0, 0, 0, 0), null, 1000);
    openCost({ key: 'DS-606', rounds: [failed], total: { ...total([failed]), usd_only: 0, unpriced: 1 } });
    const totals = await screen.findByRole('group');
    expect(totals.getAttribute('aria-label')).toContain('Notional unknown');
    expect(within(totals).getByText('unknown').getAttribute('title')).toBe(UNPRICED_TIP);
    expect(document.body.textContent).not.toContain('$0.00');
    cleanup();
    openCost({ key: 'DS-606', rounds: [round(1, R1, 2, 6060000), failed], total: { ...total([round(1, R1, 2, 6060000), failed]), usd_only: 0, unpriced: 1 } });
    expect(await screen.findByText('1 Codex round of 2 has no known cost, so Notional leaves it out.')).toBeTruthy();
  });

  it('a ticket with no round recorded says when one is', async () => {
    openCost(COST([]));
    expect((await screen.findByText(/No rounds recorded yet/)).textContent).toBe("No rounds recorded yet. A round's cost is recorded when its worker finishes.");
  });
});

// The /api/costs read: the token window for `days` and `repo`, and the bills.
const DAYS = (n, totals) => Array.from({ length: n + 1 }, (_, i) => {
  const t = totals[i] ?? tokens(0, 0, 0, 0);
  const sum = t.cache_read + t.cache_write + t.input + t.output;
  return { day: `2026-11-${String(15 - n + i).padStart(2, '0')}`, tokens: t, rounds: sum ? 1 : 0, unknown: 0, total: sum, hit: sum ? t.cache_read / (sum - t.output) : null };
});
const TOP = [
  { repo: SLUG, ticket: 'DS-606', rounds: 2, unknown: 0, total: 6100000, usd: 16.2, open: true },
  { repo: SLUG, ticket: 'DS-676', rounds: 1, unknown: 0, total: 4200000, usd: 11.4, open: true },
  { repo: SLUG, ticket: 'AIA-219', rounds: 1, unknown: 1, total: null, usd: null, open: false },
];
const WINDOW = (days, repo) => ({ empty: false, repo, days, since: '', until: '', top: TOP,
  total: { tokens: tokens(9000000, 800000, 400000, 100000), total: 10300000, usd: 27.6, ms: 0, rounds: 4, unknown: 1 }, by_day: DAYS(days, { 2: R1, 5: R2 }) });
const BILLS = { state: 'ok', header: 'Charged $676.23 in November, 1-14 · AWS $441.24 · Vercel $234.99', total: 676.23, month: 'November, 1-14',
  suppliers: [{ supplier: 'aws', label: 'AWS', total: 441.24 }, { supplier: 'vercel', label: 'Vercel', total: 234.99 }],
  rows: [{ name: 'default', total: 441.24, note: 'AWS only, no repo in desk', stale: false },
    { name: 'studia-web', total: 109.6, note: '◌ Vercel last read 12 Nov, 3 days ago', stale: true },
    { name: 'shared', total: 106.45, note: 'Vercel Pro plan $87.10 · Additional Team Seats $19.35', stale: false }],
  total_note: 'includes 14 bills from 3 days ago',
  stale: [{ supplier: 'vercel', figures: 14, days: 3, text: "Vercel hasn't answered since 12 Nov, so 14 figures are 3 days old." }] };

// The token window's days with each round's model group (token-log.mjs byDay), and the callers read
// (cache-report.mjs callerView) and the budget rows (desk-ui.mjs budgetRows) beside them.
const MODELS = (days) => DAYS(days, { 2: R1, 5: R2 }).map((d, i) => ({ ...d, models: i === 2 ? { opus: d.total - 1000000, sonnet: 1000000 } : i === 5 ? { haiku: d.total } : {} }));
const CALLER_DAYS = (n) => Array.from({ length: n + 1 }, (_, i) => {
  const callers = i === 3 ? { worker: 7100000, triage: 500000, decider: 300000, probe: 100000, interactive: 800000, subagent: 1200000 } : { worker: 0, triage: 0, decider: 0, probe: 0, interactive: 0, subagent: 0 };
  return { day: `2026-11-${String(15 - n + i).padStart(2, '0')}`, callers, total: Object.values(callers).reduce((a, b) => a + b, 0), hit: i === 3 ? 0.9 : null };
});
const caller = (name, t, hit, share) => ({ caller: name, tokens: tokens(0, 0, 0, 0), total: t, hit, share });
const CALLERS = (days) => ({ days, by_day: CALLER_DAYS(days), total: 10000000, callers: [caller('worker', 7100000, 0.91, 71), caller('triage', 500000, 0.88, 5),
  caller('decider', 300000, 0.93, 3), caller('probe', 100000, null, 1), caller('interactive', 800000, 0.79, 8), caller('subagent', 1200000, 0.84, 12)] });
const BUDGETS = [{ slug: SLUG, name: 'desk-skills', batch: 'DS-691', budget_usd: 400, spent_usd: 244, used: 61 },
  { slug: 'acme__ai-agents', name: 'ai-agents', batch: 'A-1', budget_usd: 250, spent_usd: 210, used: 84 },
  { slug: 'acme__studia-web', name: 'studia-web', budget_usd: null }];

function openUsage({ path = '/usage', empty = false, down = () => false, bills = () => BILLS, refresh = () => json({ exit: 0, stdout: '{"vercel":"read"}', stderr: '', result: 'read', at: '2026-11-15T10:12:00Z' }) } = {}) {
  const get = vi.fn(async (url, opts) => {
    const u = new URL(url, 'http://desk');
    if (down(u)) throw new TypeError('Failed to fetch');
    if (u.pathname === '/api/costs/refresh' && opts?.method === 'POST') return refresh(JSON.parse(opts.body));
    if (u.pathname === '/api/costs/callers') return json(CALLERS(Number(u.searchParams.get('days'))));
    if (u.pathname !== '/api/costs') return json({ error: { code: 'not_found' } }, 404);
    const days = Number(u.searchParams.get('days'));
    const w = WINDOW(days, u.searchParams.get('repo'));
    return json({ tokens: empty ? { ...w, empty: true, top: [], total: total([]) } : { ...w, by_day: MODELS(days) }, infra: bills(), budgets: BUDGETS });
  });
  const go = vi.fn();
  render(<Usage snapshot={{ ...SNAP, subscriptions: null }} path={path} get={get} go={go} />);
  return { get, go };
}

describe('Usage: tokens by day and top tickets', () => {
  it('AC2: the chart shows the window chosen for one repo, its totals beside it', async () => {
    const { get } = openUsage();
    await screen.findByText(/Tokens 10\.3M/);
    expect(get).toHaveBeenCalledWith('/api/costs?days=14');
    fireEvent.change(screen.getByLabelText('Repo'), { target: { value: SLUG } });
    fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
    expect(get).toHaveBeenCalledWith(`/api/costs?days=7&repo=${SLUG}`);
    expect(await screen.findByText('· last 7 days · desk-skills')).toBeTruthy();
    expect(document.querySelector('[data-tokens-total]').textContent).toBe('Tokens 10.3M · Notional $27.60 · 4 rounds · 1 unknown, not counted');
    expect(document.querySelectorAll('[data-chart] [data-day]').length).toBe(8);
  });

  it('DS-1729: while another window is read, the figures kept on screen keep the label of the window they were read for', async () => {
    let answer = null;
    const held = (u) => u.pathname === '/api/costs' && u.searchParams.get('days') === '7';
    const { get } = openUsage();
    const card = () => within(screen.getByRole('region', { name: 'Tokens by day' }));
    await screen.findByText(/Tokens 10\.3M/);
    expect(card().getByText('· last 14 days · all repos')).toBeTruthy();
    const base = get.getMockImplementation();
    get.mockImplementation((url, opts) => (held(new URL(url, 'http://desk')) ? new Promise((ok) => { answer = () => ok(base(url, opts)); }) : base(url, opts)));
    fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
    await waitFor(() => expect(answer).not.toBeNull());
    expect(screen.getByRole('radio', { name: '7 days' }).getAttribute('aria-checked')).toBe('true');
    expect(card().getByText('· last 14 days · all repos')).toBeTruthy();
    await act(async () => { answer(); });
    await waitFor(() => expect(card().getByText('· last 7 days · all repos')).toBeTruthy());
  });

  it('AC5: top tickets by tokens, highest first, with notional and rounds; an unrecorded run reads unknown', async () => {
    const { go } = openUsage();
    await screen.findByText('Top tickets by tokens');
    const rows = [...document.querySelectorAll('[data-top]')].map((r) => [...r.cells].map((c) => c.textContent));
    expect(rows).toEqual([['DS-606', '6.1M', '$16.20', '2 rounds'], ['DS-676', '4.2M', '$11.40', '1 round'], ['AIA-219', 'unknown', 'unknown', '1 round']]);
    fireEvent.click(screen.getByText('DS-676'));
    expect(go).toHaveBeenCalledWith('/t/desk-skills/DS-676');
    fireEvent.click(screen.getByText('AIA-219'));
    expect(go).not.toHaveBeenCalledWith('/t/desk-skills/AIA-219');
  });

  it('a window the server does not answer for shows the error, never the last window\'s figures under its label', async () => {
    openUsage({ down: (u) => u.searchParams.get('repo') === SLUG });
    await screen.findByText(/Tokens 10\.3M/);
    fireEvent.change(screen.getByLabelText('Repo'), { target: { value: SLUG } });
    const tokensCard = screen.getByRole('region', { name: 'Tokens by day' });
    expect((await within(tokensCard).findByRole('alert')).textContent).toBe("The server didn't answer, so costs can't be read. Try again");
    expect(document.querySelector('[data-tokens-total]')).toBeNull();
    // Top tickets keeps its place, with the error and none of the last window's tickets.
    const top = screen.getByRole('region', { name: 'Top tickets by tokens' });
    expect(within(top).getByRole('alert').textContent).toBe("The server didn't answer, so costs can't be read. Try again");
    expect(document.querySelector('[data-top]')).toBeNull();
  });

  it('while the costs are read, each card under the usage holds its place in its own shape', async () => {
    let answer = null;
    const base = (url) => {
      const u = new URL(url, 'http://desk');
      if (u.pathname === '/api/costs/callers') return json(CALLERS(Number(u.searchParams.get('days'))));
      return json({ tokens: { ...WINDOW(14, null), by_day: MODELS(14) }, infra: BILLS, budgets: BUDGETS });
    };
    const get = vi.fn((url) => (new URL(url, 'http://desk').pathname === '/api/costs' ? new Promise((ok) => { answer = () => ok(base(url)); }) : Promise.resolve(base(url))));
    render(<Usage snapshot={{ ...SNAP, no_batch: ['desk-skills', 'ai-agents'], subscriptions: null }} path="/usage" get={get} go={vi.fn()} />);
    await waitFor(() => expect(answer).not.toBeNull());
    const region = (name) => screen.getByRole('region', { name });
    const holds = (name) => region(name).querySelectorAll('.desk-hold');
    // The chart: its total's line, the plot, its legend's line.
    expect(holds('Tokens by day')).toHaveLength(3);
    // Top tickets: a body as tall as the 10 rows the server lists at most, 2rem each.
    const body = region('Top tickets by tokens').querySelector('[data-top-body]');
    expect(body.style.minHeight).toBe('20rem');
    expect(body.querySelector('[data-top-held]')).not.toBeNull();
    // By caller: a body as tall as its seven callers, `other` among them, though the answer names six.
    expect(region('By caller').querySelector('[data-caller-body]').style.minHeight).toBe('14rem');
    // Budgets: one row for each repo the snapshot names, with a batch or without, counted once.
    expect(holds('Budgets')).toHaveLength(2);
    await act(async () => { answer(); });
    await screen.findByText(/Tokens 10\.3M/);
    // With three tickets listed the body is the same body, no shorter.
    expect(region('Top tickets by tokens').querySelector('[data-top-body]')).toBe(body);
    expect(body.style.minHeight).toBe('20rem');
    expect(document.querySelector('[data-top-held]')).toBeNull();
    expect(body.querySelectorAll('[data-top]')).toHaveLength(3);
    expect(region('By caller').querySelectorAll('[data-caller]')).toHaveLength(6);
    expect(region('Tokens by day').querySelector('.desk-hold')).toBeNull();
    expect(region('Budgets').querySelector('.desk-hold')).toBeNull();
  });

  it('AC6: with no worker finished since the token log began, the chart says so', async () => {
    openUsage({ empty: true });
    expect((await screen.findByText(NO_HISTORY)).textContent).toBe('Token history starts once workers finish. None have since desk was updated.');
    const top = screen.getByRole('region', { name: 'Top tickets by tokens' });
    expect(within(top).getByText('No ticket in this window.')).toBeTruthy();
    expect(top.querySelector('[data-top-body]').style.minHeight).toBe('20rem');
  });

  it('DS-1851: with no history, no round or no answer, the message sits in the chart\'s own place', async () => {
    const place = () => document.querySelector('[data-no-chart]');
    const card = { days: 14, setDays: vi.fn(), repo: null, setRepo: vi.fn(), repos: [] };
    const { rerender } = render(<TokensCard {...card} read={{ tokens: { empty: true } }} />);
    expect(place().textContent).toBe(NO_HISTORY);
    expect(place().style.aspectRatio).toBe('636 / 230');
    rerender(<TokensCard {...card} read={{ error: 'No answer.' }} />);
    expect(within(place()).getByRole('alert').textContent).toBe('No answer.');
    rerender(<TokensCard {...card} read={{ tokens: { ...WINDOW(14, null), total: { ...WINDOW(14, null).total, rounds: 0 } } }} />);
    expect(place().textContent).toBe('No worker finished in all repos in the last 14 days.');
    rerender(<TokensCard {...card} view="caller" callers={{ error: 'No callers.' }} />);
    expect(within(place()).getByRole('alert').textContent).toBe('No callers.');
  });

  it('DS-1851: Budgets keeps the height of its rows when their read fails', () => {
    const body = () => document.querySelector('[data-budgets-body]');
    const { rerender } = render(<Budgets read={null} held={3} />);
    const tall = body().style.minHeight;
    // Three rows, and never less than the failure's own message on three lines.
    expect(tall).toMatch(/^max\(5\.5rem, calc\(3 \* /);
    rerender(<Budgets read={{ budgets: null }} held={3} />);
    expect(within(body()).getByRole('alert')).toBeTruthy();
    expect(body().style.minHeight).toBe(tall);
  });

  it('DS-1851: a ticket whose rank changes is drawn afresh, and one that keeps its rank stays', () => {
    const [a, b, c] = TOP;
    const row = (key) => document.querySelector(`[data-top="${key}"]`);
    const { rerender } = render(<TopTickets read={{ tokens: { top: [a, b, c] } }} repos={[]} />);
    const [first, last] = [row(b.ticket), row(c.ticket)];
    rerender(<TopTickets read={{ tokens: { top: [b, a, c] } }} repos={[]} />);
    expect(row(b.ticket)).not.toBe(first);
    expect(row(c.ticket)).toBe(last);
  });

  it('DS-1851: a caller whose rank changes is drawn afresh, and one that keeps its rank stays', () => {
    const [a, b, c] = ['worker', 'triage', 'probe'].map((caller, i) => ({ caller, total: 9e6 - i * 1e6, share: 30, hit: 0.9 }));
    const row = (key) => document.querySelector(`[data-caller="${key}"]`);
    const { rerender } = render(<ByCaller read={{ callers: [a, b, c] }} days={14} />);
    const [first, last] = [row('triage'), row('probe')];
    rerender(<ByCaller read={{ callers: [b, a, c] }} days={14} />);
    expect(row('triage')).not.toBe(first);
    expect(row('probe')).toBe(last);
  });

  it('DS-1851: a bill whose place by charge changes is drawn afresh, and one that keeps its place stays', () => {
    const bills = (rows) => <BillsTab read={{ infra: { ...BILLS, stale: [], rows: rows.map(([name, total]) => ({ name, total })) } }} />;
    const row = (name) => document.querySelector(`[data-bill="${name}"]`);
    const { rerender } = render(bills([['default', 441], ['studia-web', 110], ['ai-agents', 100]]));
    const [first, web] = [row('default'), row('studia-web')];
    rerender(bills([['default', 441], ['ai-agents', 120], ['studia-web', 110]]));
    expect(row('default')).toBe(first);
    expect(web.isConnected).toBe(false);
    expect([...document.querySelectorAll('[data-bill]')].map((r) => r.dataset.bill)).toEqual(['default', 'ai-agents', 'studia-web', 'total']);
  });

  it('DS-1974 AC1: Bills is drawn afresh when a bill is read or a note changes, focus kept, and not for a figure or an opened fold', () => {
    const rows = [{ name: 'default', total: 441 }, { name: 'studia-web', total: 110, note: 'Pro plan' }, { name: 'idle', total: 0 }];
    const bills = (more) => <BillsTab read={{ infra: { ...BILLS, stale: [], rows, ...more } }} />;
    const { rerender } = render(bills());
    const row = () => document.querySelector('[data-bill="studia-web"]'), fold = () => document.querySelector('[data-zeros]');
    let was = row();
    const kept = () => { const same = was === row(); was = row(); return same; };
    act(() => fold().focus());
    rerender(bills({ total: 700, header: 'Charged $700.00' }));
    fireEvent.click(fold());
    expect(kept()).toBe(true);
    // A note may take another line.
    rerender(bills({ rows: rows.map((r) => (r.note ? { ...r, note: `${r.note}, with three more seats added since the last bill` } : r)) }));
    expect([kept(), document.activeElement === fold(), fold().getAttribute('aria-expanded')]).toEqual([false, true, 'true']);
    // The summary's extra line.
    rerender(bills({ rows: [...rows, { name: 'ai-agents', total: null, unread: true }] }));
    expect(kept()).toBe(false);
    expect(document.querySelector('[data-bills-summary]').textContent).toContain('1 bill not read');
    rerender(bills());
    expect(kept()).toBe(false);
  });

  it('DS-1974: the tokens total is one line, whole in its title', () => {
    const total = { ...WINDOW(7, null).total, unpriced: 2 };
    render(<TokensCard {...{ days: 7, setDays: vi.fn(), repo: null, setRepo: vi.fn(), repos: [] }} read={{ tokens: { ...WINDOW(7, null), total } }} />);
    const line = document.querySelector('[data-tokens-total]');
    expect([line.className.includes('truncate'), line.title]).toEqual([true, line.textContent]);
    expect(line.title).toContain('1 unknown, not counted · 2 Codex rounds with no known cost');
  });

  it('DS-1851: a budget\'s line is drawn afresh when its share changes', () => {
    const budgets = (used) => <Budgets read={{ budgets: [{ slug: SLUG, name: 'desk-skills', budget_usd: 400, used }] }} held={1} />;
    const line = () => document.querySelector('[data-budget-line]');
    const { rerender } = render(budgets(9));
    const was = line();
    rerender(budgets(10));
    expect(line().textContent).toBe('desk-skills · per batch $400 · used 10%');
    expect(was.isConnected).toBe(false);
  });

  it('DS-1851: on a first load with no snapshot, the cards wait for the usage over them', async () => {
    const get = vi.fn(async () => json({ error: { code: 'not_found' } }, 404));
    const { rerender } = render(<Usage snapshot={null} path="/usage" get={get} go={vi.fn()} />);
    expect(screen.queryByRole('region', { name: 'Tokens by day' })).toBeNull();
    rerender(<Usage snapshot={{ ...SNAP, subscriptions: null }} path="/usage" get={get} go={vi.fn()} />);
    expect(await screen.findByRole('region', { name: 'Tokens by day' })).toBeTruthy();
  });
});

const figures = () => [...document.querySelectorAll('[data-bills-summary] [data-figure]')].map((f) => [...f.children].map((c) => c.textContent));
const billRows = () => [...document.querySelectorAll('[data-bill]')].map((r) => [...r.cells].map((c) => c.textContent));

describe('the Bills tab', () => {
  it('AC7: the header reads the month\'s charge and each supplier\'s', async () => {
    openUsage({ path: '/usage/bills' });
    expect(await screen.findByRole('heading', { name: 'Bills · November, 1-14' })).toBeTruthy();
    expect(figures()).toEqual([['Charged', '$676.23'], ['AWS', '$441.24'], ['Vercel', '$234.99']]);
    expect(billRows()).toEqual([
      ['default', '65%', '$441.24', 'AWS only, no repo in desk'], ['studia-web', '16%', '$109.60', '◌ Vercel last read 12 Nov, 3 days ago'],
      ['shared', '16%', '$106.45', 'Vercel Pro plan $87.10 · Additional Team Seats $19.35'], ['Total', '', '$676.23', 'includes 14 bills from 3 days ago']]);
  });

  it('DS-1884 AC2: an unread bill keeps its amount and every share unknown, and the total says it is short', async () => {
    const rows = [...BILLS.rows, { name: 'pranicuk', total: null, note: "◌ can't read: billed to GitHub account x", stale: false, unread: true },
      { name: 'half', total: 5, note: "◌ can't read: billed to GitHub account y", stale: false, unread: true }, { name: 'neon-only', total: null, note: 'Neon on the free plan', stale: false, free: true }];
    openUsage({ path: '/usage/bills', bills: () => ({ ...BILLS, rows }) });
    await screen.findByRole('heading', { name: /^Bills/ });
    expect(figures()[0]).toEqual(['Charged so far2 bills not read', '$676.23']);
    const by = Object.fromEntries(billRows().map(([name, ...r]) => [name, r.slice(0, 2)]));
    expect(by).toEqual({ default: ['Unknown', '$441.24'], 'studia-web': ['Unknown', '$109.60'], shared: ['Unknown', '$106.45'], pranicuk: ['Unknown', 'Unknown'],
      half: ['Unknown', '$5.00 so far'], 'neon-only': ['–', 'Free plan'], 'Total so far': ['', '$676.23'] });
    expect(document.body.textContent).not.toContain('$0.00');
  });

  it('DS-1884 AC2: an unread row whose known part is $0.00 is Unknown, and is not folded away with the $0.00 projects', async () => {
    const rows = [{ name: 'short', total: 0, note: '◌ AWS bill not read', stale: false, unread: true }, { name: 'nothing', total: 0, note: null, stale: false }];
    openUsage({ path: '/usage/bills', bills: () => ({ ...BILLS, stale: [], total: 0, suppliers: [{ supplier: 'aws', label: 'AWS', total: 0, unread: true }, { supplier: 'github', label: 'GitHub', total: 0 }], rows }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Show 1 project at $0.00' }));
    expect(billRows().map((r) => r.slice(0, 3))).toEqual([['short', 'Unknown', 'Unknown'], ['nothing', 'Unknown', '$0.00'], ['Total so far', '', 'Unknown']]);
    expect(figures()).toEqual([['Charged so far1 bill not read', 'Unknown'], ['AWS', 'Unknown'], ['GitHub', '$0.00']]);
  });

  it('DS-1884 AC2: a row whose bill was read and charged it nothing of its own leaves the total and shares whole', async () => {
    const rows = [...BILLS.rows, { name: 'linked', total: null, note: 'AWS bill counted under default', stale: false, uncharged: true }];
    openUsage({ path: '/usage/bills', bills: () => ({ ...BILLS, rows }) });
    await screen.findByRole('heading', { name: /^Bills/ });
    expect(figures()[0]).toEqual(['Charged', '$676.23']);
    expect(billRows().filter((r) => ['default', 'linked'].includes(r[0]))).toEqual([['default', '65%', '$441.24', 'AWS only, no repo in desk'], ['linked', '–', '–', 'AWS bill counted under default']]);
  });

  it('DS-1884 AC2: with no bill read at all the charge is unknown, never $0.00', async () => {
    openUsage({ path: '/usage/bills', bills: () => ({ state: 'unread', text: 'No cost reading yet. desk-q reads them in the background.' }) });
    await screen.findByText(/^No cost reading yet/);
    expect(figures()).toEqual([['Charged', 'Unknown']]);
    expect(document.body.textContent).not.toMatch(/\$|£/);
  });

  it('AC8: a supplier that stopped answering says since when', async () => {
    openUsage({ path: '/usage/bills' });
    expect((await screen.findByText(/hasn't answered/)).textContent).toBe("Vercel hasn't answered since 12 Nov, so 14 figures are 3 days old.");
  });

  it('the tabs move between Usage and Bills', async () => {
    const { go } = openUsage({ path: '/usage/bills' });
    await screen.findByRole('heading', { name: /^Bills/ });
    expect(screen.getByRole('button', { name: 'Bills' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(go).toHaveBeenCalledWith('/usage');
  });
});

// Each stack's height in a day's bar, by its fill, for the bar drawn for `day`.
const stacks = (day) => [...document.querySelectorAll(`[data-chart] [data-day="${day}"] rect`)].filter((r) => Number(r.getAttribute('height')) > 0).map((r) => r.getAttribute('fill'));
const legend = () => [...document.querySelectorAll('[data-legend] > span')].map((s) => s.textContent);

describe('Usage: tokens by caller and by model, and budgets', () => {
  it('AC1: the Caller split stacks each day\'s bar by worker, triage, decider, probe, interactive and subagent', async () => {
    const { get } = openUsage();
    await screen.findByText(/Tokens 10\.3M/);
    fireEvent.click(screen.getByRole('radio', { name: 'Caller' }));
    expect(get).toHaveBeenCalledWith('/api/costs/callers?days=14');
    await screen.findByText(/every caller/);
    expect(legend()).toEqual(['worker', 'triage', 'decider', 'probe', 'interactive', 'subagent', 'cache hit % (right axis)']);
    expect(stacks('2026-11-04')).toEqual(['var(--c4)', 'var(--c1)', 'var(--muted-fg)', 'var(--border)', 'var(--c2)', 'var(--c3)']);
    expect(within(screen.getByRole('region', { name: 'Tokens by day' })).getByText('· last 14 days · all repos')).toBeTruthy();
    expect(screen.queryByLabelText('Repo')).toBeNull();
  });

  it('AC2: the Model split stacks each day\'s bar by the models its rounds ran on', async () => {
    openUsage();
    await screen.findByText(/Tokens 10\.3M/);
    fireEvent.click(screen.getByRole('radio', { name: 'Model' }));
    expect(legend()).toEqual(['opus', 'sonnet', 'haiku', 'cache hit % (right axis)']);
    expect(stacks('2026-11-03')).toEqual(['var(--c4)', 'var(--c3)']);
    expect(stacks('2026-11-06')).toEqual(['var(--c2)']);
  });

  it('AC3: By caller lists the six callers with tokens, cache hit and shares that add to 100%', async () => {
    openUsage();
    const table = await screen.findByRole('region', { name: 'By caller' });
    await within(table).findByText('worker');
    const rows = [...table.querySelectorAll('[data-caller]')].map((r) => [...r.cells].map((c) => c.textContent));
    expect(rows).toEqual([['worker', '7.1M', '71%', 'hit 91%'], ['triage', '0.50M', '5%', 'hit 88%'], ['decider', '0.30M', '3%', 'hit 93%'],
      ['probe', '0.10M', '1%', 'hit —'], ['interactive', '0.80M', '8%', 'hit 79%'], ['subagent', '1.2M', '12%', 'hit 84%']]);
    expect(rows.reduce((n, r) => n + Number.parseInt(r[2], 10), 0)).toBe(100);
  });

  it('AC4: a repo with a batch budget reads its budget and how much its batch has used', async () => {
    openUsage();
    const row = await screen.findByText((_, el) => el?.getAttribute?.('data-budget') === 'desk-skills');
    expect(row.querySelector('span').textContent).toBe('desk-skills · per batch $400 · used 61%');
    expect(row.querySelector('[role="meter"]').getAttribute('aria-valuenow')).toBe('61');
    const ai = document.querySelector('[data-budget="ai-agents"]');
    expect(ai.querySelector('.text-needs').textContent).toBe('used 84%');
  });

  it('AC5: a repo with no budget says how to add one and draws no bar', async () => {
    openUsage();
    const row = await screen.findByText((_, el) => el?.getAttribute?.('data-budget') === 'studia-web');
    expect(row.textContent).toBe('studia-web · No budget set. Add one with /desk-setup.');
    expect(row.querySelector('[role="meter"]')).toBeNull();
  });
});

describe('the Bills tab: Try again and the $0.00 rows', () => {
  const read = { ...BILLS, stale: [], suppliers: [{ supplier: 'aws', label: 'AWS', total: 441.24 }, { supplier: 'vercel', label: 'Vercel', total: 234.99 }],
    rows: BILLS.rows.map((r) => (r.name === 'studia-web' ? { ...r, total: 112.4, note: null, stale: false } : r)), total_note: null };
  const stillStale = () => ({ ...BILLS, suppliers: read.suppliers, stale: [{ ...BILLS.stale[0], tried_at: '2026-11-15T10:12:00Z' }] });

  it('AC6: Try again runs the refresh for Vercel, then shows the new figures with their time', async () => {
    let answered = false;
    const { get } = openUsage({ path: '/usage/bills', bills: () => (answered ? read : { ...BILLS, suppliers: read.suppliers }), refresh: (body) => { answered = true; return json({ exit: 0, stdout: '', stderr: '', result: 'read', at: '2026-11-15T10:12:00Z', body }); } });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(get).toHaveBeenCalledWith('/api/costs/refresh', expect.objectContaining({ method: 'POST', body: JSON.stringify({ supplier: 'vercel' }) }));
    const done = await screen.findByText(/Vercel read at/);
    expect(done.textContent).toBe(`Vercel read at ${new Date('2026-11-15T10:12:00Z').toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. The figures below are its new ones.`);
    expect(document.querySelector('[data-stale]')).toBeNull();
    expect([...document.querySelector('[data-bill="studia-web"]').cells].map((c) => c.textContent)).toEqual(['studia-web', '17%', '$112.40', '']);
  });

  it('AC7: with Vercel still not answering, the alert stays with the attempt\'s time and the last good figures stay', async () => {
    let tried = false;
    openUsage({ path: '/usage/bills', bills: () => (tried ? stillStale() : { ...BILLS, suppliers: read.suppliers }), refresh: () => { tried = true; return json({ exit: 0, stdout: '', stderr: '', result: "didn't answer: HTTP 503", at: '2026-11-15T10:12:00Z' }); } });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    const line = await screen.findByText(/Tried again at/);
    expect(line.textContent).toBe(`Tried again at ${new Date('2026-11-15T10:12:00Z').toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Vercel still didn't answer (HTTP 503), so the figures below are the last good ones.`);
    expect(document.querySelector('[data-stale="vercel"]')).toBeTruthy();
    expect([...document.querySelector('[data-bill="studia-web"]').cells][2].textContent).toBe('$109.60');
  });

  it('AC7: the stale alert keeps the last attempt\'s time when the tab is opened again', async () => {
    openUsage({ path: '/usage/bills', bills: () => stillStale() });
    const line = await screen.findByText(/Tried again at/);
    expect(line.textContent).toBe(`Tried again at ${new Date('2026-11-15T10:12:00Z').toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Vercel still didn't answer, so the figures below are the last good ones.`);
  });

  it('a Try again that did not answer never reads as new figures, even where the alert clears', async () => {
    let tried = false;
    openUsage({ path: '/usage/bills', bills: () => (tried ? read : { ...BILLS, suppliers: read.suppliers }), refresh: () => { tried = true; return json({ exit: 0, stdout: '', stderr: '', result: "didn't answer: HTTP 503", at: '2026-11-15T10:12:00Z' }); } });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect((await screen.findByText(/Tried again at/)).textContent).toMatch(/Vercel still didn't answer \(HTTP 503\)/);
    expect(screen.queryByText(/Vercel read at/)).toBeNull();
  });

  it('a Try again the server could not run says so, and the alert stays', async () => {
    openUsage({ path: '/usage/bills', bills: () => ({ ...BILLS, suppliers: read.suppliers }), refresh: () => json({ exit: 1, stdout: '', stderr: 'cost-cache: boom' }, 500) });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect((await screen.findByText(/couldn't run the reading/)).textContent).toMatch(/Desk couldn't run the reading: cost-cache: boom$/);
  });

  it('AC8: 11 projects charged $0.00 fold into one row that lists them when pressed', async () => {
    const zero = Array.from({ length: 11 }, (_, i) => ({ name: `idle-${i + 1}`, total: 0, note: null, stale: false }));
    openUsage({ path: '/usage/bills', bills: () => ({ ...read, rows: [...read.rows, ...zero] }) });
    const toggle = await screen.findByRole('button', { name: 'Show 11 projects at $0.00' });
    expect(document.querySelector('[data-bill="idle-1"]')).toBeNull();
    fireEvent.click(toggle);
    expect([...document.querySelectorAll('[data-bill^="idle-"]')].map((r) => r.cells[2].textContent)).toEqual(Array(11).fill('$0.00'));
    expect(screen.getByRole('button', { name: 'Hide 11 projects at $0.00' }).getAttribute('aria-expanded')).toBe('true');
  });

});

describe('the figures', () => {
  it('tokens in millions as the design writes them, and wall time as worker-cost does', () => {
    expect([mtok(4200000), mtok(310000), mtok(80000), mtok(9000)]).toEqual(['4.2M', '0.31M', '0.08M', '9,000']);
    expect([wall(8040000), wall(185000)]).toEqual(['2h 14m', '3m 05s']);
  });
});
