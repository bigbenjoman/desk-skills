import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AsOf, Field, FieldError, Hold, PaneHead, ReadStamp, ResourceStamp, fontsReady } from './loading.jsx';
import { Frame } from './frame.jsx';
import { Queue } from './queue.jsx';
import { TicketPage } from './ticket.jsx';
import { CostTab } from './costs.jsx';
import { client, KEPT_HEADER, readAgain, remember, useResource } from './resources.js';
import { json } from './test-server.js';

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('shared loading states', () => {
  it('Hold keeps its space but paints no placeholder for a read under 300 ms', () => {
    vi.useFakeTimers();
    const { rerender } = render(<Hold className="h-4 w-20" />);
    const ink = document.querySelector('[data-placeholder]');
    expect(ink.style.visibility).toBe('hidden');
    act(() => vi.advanceTimersByTime(299));
    expect(ink.style.visibility).toBe('hidden');
    rerender(<Hold pending={false}>42</Hold>);
    act(() => vi.advanceTimersByTime(1));
    expect(document.querySelector('[data-placeholder]')).toBeNull();
    expect(screen.getByText('42')).toBeTruthy();
  });

  it.each([false, true])('Hold never animates and Field keeps its width (reduced motion: %s)', (reduced) => {
    window.matchMedia = vi.fn(() => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
    vi.useFakeTimers();
    const { rerender } = render(<Field pending width="10ch" />);
    act(() => vi.advanceTimersByTime(300));
    expect(document.querySelector('[data-placeholder]').style.visibility).toBe('visible');
    const slot = document.querySelector('.desk-field');
    expect(slot.style.width).toBe('10ch');
    rerender(<Field value={1234} width="10ch" />);
    expect(document.querySelector('.desk-field')).toBe(slot);
    expect(slot.style.width).toBe('10ch');
    expect(document.body.innerHTML).not.toMatch(/animate-|transition/);
  });

  it('fontsReady waits for every face the page declares, once each, and no longer than its limit where one never loads', async () => {
    vi.useFakeTimers();
    const asked = [];
    let done = false;
    // A face's subsets (here Geist Sans 600 twice) share one family, weight and style, and a browser may quote the family.
    const declared = [{ family: 'Geist Sans', weight: '400', style: 'normal' }, { family: '"Geist Sans"', weight: '600', style: 'normal' },
      { family: 'Geist Sans', weight: '600', style: 'normal' }, { family: 'Geist Mono', weight: '500', style: 'normal' }];
    const set = (load) => ({ load, [Symbol.iterator]: () => declared[Symbol.iterator]() });
    await fontsReady(set((f) => { asked.push(f); return Promise.resolve([]); })).then(() => { done = true; });
    expect(done).toBe(true);
    expect(asked).toEqual(['normal 400 13px "Geist Sans"', 'normal 600 13px "Geist Sans"', 'normal 500 13px "Geist Mono"']);
    let late = false;
    fontsReady(set(() => new Promise(() => {})), 300).then(() => { late = true; });
    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    expect(late).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(late).toBe(true);
    await expect(fontsReady(set(() => Promise.reject(new Error('no face'))))).resolves.toBeUndefined();
    await expect(fontsReady(null)).resolves.toBeUndefined();
  });

  it('keeps zero as a known figure, and an unanswered field has a dash, inline error and retry', () => {
    const retry = vi.fn();
    const { rerender } = render(<Field value={0} />);
    expect(screen.getByText('0')).toBeTruthy();
    rerender(<Field error="GitHub did not answer." retry={retry} />);
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('GitHub did not answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('AsOf and FieldError name the source and wire Try again', () => {
    const retry = vi.fn();
    render(<><AsOf at={new Date(2026, 11, 17, 10, 7)} source="Jira" failed retry={retry} /><FieldError source="GitHub" /></>);
    expect(screen.getByText(/◌ As of 10:07/).textContent).toContain('Jira did not answer');
    expect(screen.getByRole('alert').textContent).toBe('GitHub did not answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it.each(['GitHub', 'Jira'])('PaneHead shows the title immediately, its stamp naming %s only after 3 seconds without data', (source) => {
    vi.useFakeTimers();
    const { rerender } = render(<PaneHead title="PR & CI"><ReadStamp source={source} pending /></PaneHead>);
    expect(screen.getByRole('heading').textContent).toBe('PR & CI');
    act(() => vi.advanceTimersByTime(2999));
    expect(screen.queryByText(`Asking ${source}…`)).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText(`Asking ${source}…`)).toBeTruthy();
    rerender(<PaneHead title="PR & CI"><ReadStamp source={source} pending has at={Date.now()} /></PaneHead>);
    expect(screen.queryByText(`Asking ${source}…`)).toBeNull();
  });

  it('stamps data as it crosses its freshness window, and stamps a failed kept value immediately', () => {
    vi.useFakeTimers();
    const at = Date.now();
    const { rerender } = render(<ReadStamp has at={at} />);
    expect(document.querySelector('[data-as-of]')).toBeNull();
    act(() => vi.advanceTimersByTime(61000));
    expect(document.querySelector('[data-as-of]').textContent).toMatch(/^◌ As of /);
    rerender(<ReadStamp has at={Date.now()} error="unanswered" source="Jira" retry={() => {}} />);
    expect(screen.getByText(/Jira did not answer/)).toBeTruthy();
  });

  it("with aged off, the screen's own stamp stands in for the age, and gives way to an unanswered read", () => {
    vi.useFakeTimers();
    const at = Date.now() - 120000;
    const { rerender } = render(<ReadStamp has at={at} aged={false}><span>Built 09:00</span></ReadStamp>);
    expect(screen.getByText('Built 09:00')).toBeTruthy();
    expect(document.querySelector('[data-as-of]')).toBeNull();
    rerender(<ReadStamp has at={at} aged={false} error="unanswered" source="Desk"><span>Built 09:00</span></ReadStamp>);
    expect(screen.queryByText('Built 09:00')).toBeNull();
    expect(screen.getByText(/Desk did not answer/)).toBeTruthy();
  });

  it('the title badge never invents an all-clear while its count is unknown', () => {
    window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const { rerender } = render(<Frame path="/" routes={{}} go={() => {}} />);
    expect(screen.getByLabelText('Needs-you count pending')).toBeTruthy();
    expect(document.querySelector('[data-count="needs"]').textContent).toBe('');
    expect(screen.queryByLabelText('Nothing needs you')).toBeNull();
    rerender(<Frame snapshot={{ needs_you: { count: 0 } }} path="/" routes={{}} go={() => {}} />);
    expect(screen.getByLabelText('Nothing needs you')).toBeTruthy();
    expect(document.querySelector('[data-count="needs"]').textContent).toBe('0');
  });

  it('cold Queue, Ticket and Cost show their headings and tabs with no full-pane Reading', () => {
    const get = () => new Promise(() => {});
    const { unmount } = render(<Queue path="/repos/acme__desk" go={() => {}} get={get} />);
    expect(screen.getByRole('heading', { name: 'desk · Queue' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Board' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('Reading');
    const figures = [...document.querySelectorAll('[data-counts] [data-figure] dd')];
    expect(figures).toHaveLength(5);
    expect(figures.every((dd) => dd.querySelector('[data-placeholder]') && dd.textContent === '')).toBe(true);
    unmount();
    const ticket = render(<TicketPage path="/t/desk/DS-1" go={() => {}} get={get} snapshot={{ repos: [{ name: 'desk', slug: 'acme__desk' }] }} />);
    expect(screen.getByRole('navigation', { name: 'Ticket' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cost' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('Reading');
    ticket.unmount();
    render(<CostTab ticket="DS-1" base="/api/ticket" get={get} />);
    expect(screen.getByRole('heading', { name: 'Cost' })).toBeTruthy();
    expect(screen.getByText('Tokens')).toBeTruthy();
  });

  it('a cold Cost failure draws a dash in each total and says why once', async () => {
    render(<CostTab ticket="DS-9" base="/api/ticket-cold-cost" get={async () => { throw new Error('down'); }} />);
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert.textContent).toBe("The server didn't answer, so DS-9's cost can't be read. Try again");
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy();
    for (const label of ['Tokens', 'Notional', 'Wall']) expect(screen.getByText(label).nextSibling.textContent).toBe('—');
  });

  it.each(['network', 'kept', 'pass'])('keeps a value and its timestamp after a %s failure', async (kind) => {
    const url = '/api/health';
    const at = Date.now() - 120000;
    remember(url, { count: 7 });
    client.setQueryData([url], client.getQueryData([url]), { updatedAt: at });
    let fail = false;
    const get = async () => {
      if (fail) {
        if (kind === 'kept') return new Response(JSON.stringify({ count: 7 }), { status: 200, headers: { [KEPT_HEADER]: '1' } });
        if (kind === 'pass') return json({ count: 0, source: 'pass', note: 'GitHub is not answering.' });
        if (kind === 'http') return json({ error: { message: 'Unavailable' } }, 503); if (kind === 'source') return json({ state: 'error', text: 'Jira did not answer' }); throw new Error('down'); }
      return json({ count: 7 });
    };
    function Value() {
      const q = useResource(get, url, 0, { fresh: Infinity });
      return <><Field value={q.data?.body?.count} /><ResourceStamp url={url} source="GitHub" /></>;
    }
    render(<Value />);
    expect(screen.getByText('7')).toBeTruthy();
    fail = true;
    await act(async () => { await readAgain(url); });
    expect(screen.getByText('7')).toBeTruthy();
    expect(screen.getByText(/GitHub did not answer/).textContent).toContain('◌ As of');
    expect(document.querySelector('[data-as-of]').textContent).toContain(new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it.each(['http', 'source', 'auth'])("passes a %s refusal through over a kept value, so the pane shows the server's words", async (kind) => {
    const url = '/api/health';
    remember(url, { state: 'ok', count: 7 });
    client.setQueryData([url], client.getQueryData([url]), { updatedAt: Date.now() - 120000 });
    let fail = false;
    const get = async () => {
      if (!fail) return json({ state: 'ok', count: 7 });
      if (kind === 'http') return json({ error: { message: 'Unavailable' } }, 503);
      return json({ state: kind === 'auth' ? 'auth' : 'error', text: 'Run /desk-setup to add a new one.' });
    };
    function Value() {
      const q = useResource(get, url, 0, { fresh: Infinity });
      const d = q.data;
      return <><p>{d?.ok ? d.body.text ?? d.body.count : d?.error}</p><ResourceStamp url={url} source="Jira" /></>;
    }
    render(<Value />);
    expect(screen.getByText('7')).toBeTruthy();
    fail = true;
    await act(async () => { await readAgain(url); });
    expect(screen.queryByText('7')).toBeNull();
    expect(screen.getByText(kind === 'http' ? 'Unavailable' : 'Run /desk-setup to add a new one.')).toBeTruthy();
    // The stamp says nothing over the server's own words: no "did not answer", no Try again.
    expect(document.querySelector('.desk-resource-stamp').textContent).toBe('');
  });

  it('DS-1851: a stamp whose words grow as its read fails is drawn afresh, since they end at the right and would move', async () => {
    const url = '/api/decisions';
    remember(url, { count: 7 });
    client.setQueryData([url], client.getQueryData([url]), { updatedAt: Date.now() - 120000 });
    const get = async () => { throw new Error('down'); };
    function Value() { useResource(get, url, 0, { fresh: Infinity }); return <ResourceStamp url={url} />; }
    render(<Value />);
    const old = document.querySelector('.desk-resource-stamp');
    expect(old.textContent).toMatch(/^◌ As of \d\d:\d\d$/);
    await act(async () => { await readAgain(url); });
    expect(document.querySelector('.desk-resource-stamp').textContent).toMatch(/Desk did not answer/);
    expect(old.isConnected).toBe(false);
  });

  it.each([[true, /^◌ As of \d\d:\d\d · Desk did not answer$/, ' · Try again'], [false, /^Desk did not answer\.$/, ' Try again']])(
    'DS-1851: a stamp in a short row cuts its words, whole in a tooltip, and never its Try again (a value kept: %s)', (has, words, button) => {
      const retry = vi.fn();
      render(<ReadStamp cut has={has} at={Date.now() - 120000} error="Desk did not answer." source="Desk" retry={retry} />);
      const [said, again] = document.querySelector('.desk-read-stamp > span').children;
      expect(said.title).toMatch(words);
      expect(said.textContent).toBe(said.title);
      expect(said.className).toBe('min-w-0 truncate');
      expect(again.textContent).toBe(button);
      expect(again.className).toContain('shrink-0');
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(retry).toHaveBeenCalledOnce();
    });

  it('a stamp given its screen\'s own read calls that, not a query the screen never made', async () => {
    const url = '/api/inbox-own';
    const retry = vi.fn();
    remember(url, { count: 7 });
    client.setQueryData([url], { ok: true, body: { count: 7 }, at: 0, kept: true });
    render(<ResourceStamp url={url} retry={retry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it.each(['network'])('names the source and offers retry after a cold %s failure', async () => {
    const url = '/api/health';
    const get = vi.fn(async () => { throw new Error('down'); });
    function Value() {
      useResource(get, url);
      return <ResourceStamp url={url} source="Jira" />;
    }
    render(<Value />);
    // No live-region role: the pane's own inline error line announces the failure, once.
    expect((await screen.findByText('Jira did not answer.', { exact: false })).closest('.desk-read-stamp')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('[data-as-of]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(get).toHaveBeenCalledTimes(2);
  });
});
