import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Decisions } from './decisions.jsx';

const at = (h, m) => new Date(2026, 10, 28, h, m).toISOString();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const SINCE = at(8, 0);
const call = (n, ticket, h, m, more = {}) => ({ id: `d${n}`, at: at(h, m), repo: 'desk-skills', ticket, question: `Question ${n}: keep it or change it?`,
  options: [`keep ${n}`, `change ${n}`], chose: `keep ${n}`, was: null, by: null, category: 'engineering', pr: null, source: 'worker', ...more });

// 12 calls over four tickets, the server's newest first.
const TWELVE = [
  call(1, 'DS-679', 9, 43, { question: "The browser half of test_stitch.mjs is skipped on CI's runner with no expiry (review P1): install desk's Playwright in CI in this PR, or give the skip an expiry and a follow-up ticket?",
    options: ["create follow-up DS-681 (CI installs desk's Playwright, skip fails in CI) and name it on the skip", "change .github/workflows/tests.yml in this PR to install desk's Playwright"],
    chose: "create follow-up DS-681 (CI installs desk's Playwright, skip fails in CI) and name it on the skip" }),
  call(2, 'DS-563', 9, 12), call(3, 'DS-679', 9, 5), call(4, 'DS-585', 8, 31, { options: ['a', 'b', 'c'], chose: 'a' }),
  call(5, 'DS-563', 8, 30), call(6, 'DS-600', 8, 29), call(7, 'DS-600', 8, 28), call(8, 'DS-563', 8, 20),
  call(9, 'DS-679', 8, 15), call(10, 'DS-600', 8, 10), call(11, 'DS-585', 8, 5), call(12, 'DS-600', 8, 1),
];

function open(body) {
  const get = vi.fn(async (url) => (url === '/api/decisions' ? json(body) : json({ error: { message: 'No such route.' } }, 404)));
  render(<Decisions snapshot={{ at: at(10, 8) }} get={get} />);
  return get;
}

afterEach(cleanup);

describe('Decisions', () => {
  it('the read stamp keeps its place in the header: it comes before the count, which is read later', async () => {
    open({ since: SINCE, checkin: true, items: TWELVE });
    const head = screen.getByRole('heading', { level: 1 }).parentElement;
    const stamp = head.querySelector('.desk-resource-stamp');
    expect(head.children[1]).toBe(stamp);
    const count = await screen.findByText('12 since the 08:00 check-in');
    expect([...head.children].indexOf(stamp)).toBe(1);
    expect([...head.children].indexOf(count)).toBe(2);
  });

  it('AC5 12 since the 08:00 check-in, grouped by ticket, newest first, each with its question, choice and other options', async () => {
    open({ since: SINCE, checkin: true, items: TWELVE });
    await screen.findByText('12 since the 08:00 check-in');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Decisions');
    const groups = [...document.querySelectorAll('[data-group]')];
    expect(groups.map((g) => g.getAttribute('data-group'))).toEqual(['DS-679', 'DS-563', 'DS-585', 'DS-600']);
    expect([...groups[0].querySelectorAll('[data-decision]')].map((d) => d.getAttribute('data-decision'))).toEqual(['d1', 'd3', 'd9']);
    const first = groups[0].querySelector('[data-decision]');
    expect(first.textContent).toContain('DS-679· 09:43 · desk-skills');
    expect(first.querySelector('[data-question]').textContent).toBe(TWELVE[0].question);
    expect(first.querySelector('[data-chose]').textContent).toBe(`✓Chose ${TWELVE[0].chose}`);
    expect(first.querySelector('[data-others]').textContent).toBe(`○Other option: ${TWELVE[0].options[1]}`);
    const many = document.querySelector('[data-decision="d4"] [data-others]').textContent;
    expect(many).toBe('○Other options: b; c');
    expect(document.querySelectorAll('[data-decision]').length).toBe(12);
  });

  it('AC6 with none since the 08:00 check-in it says so', async () => {
    open({ since: SINCE, checkin: true, items: [] });
    await screen.findByText('No decisions taken since the 08:00 check-in.');
    expect(document.querySelector('[data-sub]').textContent).toBe('0 since the 08:00 check-in');
  });

  it('DS-1851 a call overridden since the last read draws the cards under it afresh, and an unchanged answer leaves them', async () => {
    const [one, two] = [call(1, 'DS-1', 9, 5), call(2, 'DS-2', 9, 0)];
    const answers = [[one, two], [one, two], [{ ...one, chose: 'change 1', was: 'keep 1', by: 'ben' }, two]];
    const get = vi.fn(async () => json({ since: SINCE, checkin: true, items: answers.shift() }));
    const page = (rev) => <Decisions snapshot={{ at: at(10, 8), decisions: { rev } }} get={get} />;
    const under = () => document.querySelector('[data-decision="d2"]');
    const { rerender } = render(page('a'));
    await screen.findByText(/2 since/);
    const was = under();
    rerender(page('b'));
    await vi.waitFor(() => expect(answers.length).toBe(1));
    await new Promise((done) => { setTimeout(done, 0); });
    expect(under()).toBe(was);
    rerender(page('c'));
    await screen.findByText(/overridden by ben/);
    expect(was.isConnected).toBe(false);
  });

  it('an overridden call shows the person\'s choice and what desk chose', async () => {
    open({ since: SINCE, checkin: true, items: [call(1, 'DS-1', 9, 0, { chose: 'change 1', was: 'keep 1', by: 'ben' })] });
    await screen.findByText(/1 since/);
    expect(document.querySelector('[data-chose]').textContent).toBe('✓Chose change 1 (overridden by ben; desk chose keep 1)');
    expect(document.querySelector('[data-others]').textContent).toBe('○Other option: keep 1');
  });
});
