// The Inbox's lever item: a lever desk paused, answered with levers decide and undone with levers undo
// through desk-ui's levers route, with a stubbed server that records each request and its body.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Inbox } from './inbox.jsx';
import { client } from './resources.js';
import { json } from './test-server.js';

const repo = (name) => ({ id: `acme__${name}`, slug: `acme__${name}`, name, error: null, needs_you: 0, production_broken: [] });
const snapshot = { at: new Date().toISOString(), needs_you: { count: 1 }, machine: { running: 0 }, repos: [repo('ai-agents'), repo('desk-skills')] };
const CODEX = {
  id: 'lever:ai-agents:codex:2026-12-04T08:00:00.000Z', key: 'codex', kind: 'lever', repo: 'ai-agents', question: 'codex was turned off twice in ai-agents and is paused until you decide',
  since: new Date(Date.now() - 33 * 3_600_000).toISOString(), actions: [], lever: 'codex', pair: false, text: 'codex turned off twice: its own step failed on both tickets.',
  choices: [{ choice: 'off', command: 'levers decide ai-agents codex off' }, { choice: 'trial', command: 'levers decide ai-agents codex trial' }],
  everywhere: ['ai-agents', 'desk-skills'],
};
const LIST = { items: [CODEX], grants: {}, recorded: [], github: { ok: true }, settled_at: null, next_pass_at: null, next_checkin_at: null };

// `answers` maps a repo slug to the levers route's answer for it, by op.
function server(answers = {}) {
  const posts = [];
  const get = vi.fn(async (url, o) => {
    if (o?.method === 'POST') {
      const body = JSON.parse(o.body);
      posts.push({ url, body });
      const slug = /^\/api\/repos\/([^/]+)\/levers$/.exec(url)?.[1];
      const a = answers[slug]?.[body.op] ?? { exit: 0, stdout: `levers: ${body.op} ok\n`, stderr: '' };
      return json(a, a.exit === 0 ? 200 : a.exit === 2 ? 409 : 500);
    }
    return json(LIST);
  });
  return { get, posts };
}
async function open(s = server()) {
  render(<Inbox get={s.get} snapshot={snapshot} go={vi.fn()} />);
  await waitFor(() => expect(document.querySelector('[data-lever-detail]')).toBeTruthy());
  return s;
}
const choose = (label) => fireEvent.click(screen.getByRole('radio', { name: new RegExp(`^${label}`) }));
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => { cleanup(); localStorage.clear(); });

describe('the Inbox lever item', () => {
  it('shows the lever, its repo, the question word for word and its evidence', async () => {
    await open();
    const d = document.querySelector('[data-lever-detail]');
    expect(within(d).getByRole('heading').textContent).toBe(CODEX.question);
    expect(d.querySelector('[data-evidence]').textContent).toBe(CODEX.text);
    expect([...d.querySelectorAll('input[type="radio"]')].map((r) => r.closest('label').querySelector('span span').textContent))
      .toEqual(['Keep codex off in ai-agents', 'Try codex again in ai-agents', 'Turn codex off everywhere']);
  });

  // The item's id names none of its words, so a newer build's come under the same one (DS-1974).
  it.each([['longer evidence', { text: `${CODEX.text} It failed on a third since.` }], ['another repo it is on in', { everywhere: ['ai-agents', 'desk-skills', 'shop'] }]])('AC1 %s is drawn afresh, with the choice and the focus kept', async (_, more) => {
    await open();
    choose('Turn codex off everywhere');
    const chosen = () => screen.getByRole('radio', { name: /^Turn codex off everywhere/ }), was = chosen();
    was.focus();
    const again = (item) => act(async () => { client.setQueryData(['/api/inbox'], (held) => ({ ...held, body: { ...LIST, items: [item] } })); });
    await again({ ...CODEX });
    expect(was.isConnected).toBe(true);
    await again({ ...CODEX, ...more });
    expect(was.isConnected).toBe(false);
    expect([chosen().checked, document.activeElement]).toEqual([true, chosen()]);
  });

  it('AC6 records keep off with levers decide, then says so with the output as written and Undo', async () => {
    const s = await open(server({ acme__ai_agents: {} }));
    choose('Keep codex off in ai-agents');
    expect(document.querySelector('[data-runs]').textContent).toBe('Runs: levers decide ai-agents codex off · Records an override in levers.jsonl and a line in decisions.jsonl.');
    press('Keep it off');
    await waitFor(() => expect(document.querySelector('[data-recorded]')).toBeTruthy());
    expect(s.posts).toEqual([{ url: '/api/repos/acme__ai-agents/levers', body: { op: 'decide', lever: 'codex', choice: 'off' } }]);
    expect(document.querySelector('[data-recorded] [role="status"]').textContent)
      .toMatch(/^✓Recorded: keep codex off in ai-agents, at \d\d:\d\d\. Levers shows codex as Off in ai-agents after its next build\.$/);
    expect(document.querySelector('[data-run="ai-agents"] pre').textContent).toBe('levers: decide ok');
    expect(screen.getByRole('button', { name: 'Undo this decision' })).toBeTruthy();
  });

  it('AC7 Try codex again: the Runs line names levers decide … trial', async () => {
    await open();
    choose('Try codex again in ai-agents');
    expect(document.querySelector('[data-runs]').textContent).toBe('Runs: levers decide ai-agents codex trial · Records an override in levers.jsonl and a line in decisions.jsonl.');
  });

  it('AC8 off everywhere: an inline confirm naming each repo and its command', async () => {
    await open();
    choose('Turn codex off everywhere');
    press('Turn off in 2 repos…');
    const c = document.querySelector('[data-confirm]');
    expect(c.querySelector('p').textContent).toBe('Turn codex off in ai-agents and desk-skills? Each repo gets its own override. To undo it, undo it in each repo.');
    expect([...c.querySelectorAll('code')].map((x) => x.textContent)).toEqual(['levers decide ai-agents codex off', 'levers decide desk-skills codex off']);
    expect(within(c).getByRole('button', { name: 'Keep deciding' })).toBeTruthy();
    expect(within(c).getByRole('button', { name: 'Turn off in 2 repos' })).toBeTruthy();
    fireEvent.click(within(c).getByRole('button', { name: 'Keep deciding' }));
    expect(document.querySelector('[data-confirm]')).toBeNull();
  });

  it('AC9 Turn off in 2 repos runs levers decide once per repo, each with its own ✓ or ✕', async () => {
    const answers = { 'acme__desk-skills': { decide: { exit: 2, stdout: '', stderr: 'levers: desk-skills\'s Phase 0 levers row is not auto' } } };
    const s = await open(server(answers));
    choose('Turn codex off everywhere');
    press('Turn off in 2 repos…');
    fireEvent.click(within(document.querySelector('[data-confirm]')).getByRole('button', { name: 'Turn off in 2 repos' }));
    await waitFor(() => expect(document.querySelector('[data-outcome="failed"]')).toBeTruthy());
    expect(s.posts.map((p) => [p.url, p.body])).toEqual([
      ['/api/repos/acme__ai-agents/levers', { op: 'decide', lever: 'codex', choice: 'off' }],
      ['/api/repos/acme__desk-skills/levers', { op: 'decide', lever: 'codex', choice: 'off' }],
    ]);
    expect(document.querySelector('[data-run="ai-agents"]').hasAttribute('data-ok')).toBe(true);
    expect(document.querySelector('[data-run="ai-agents"] span span').textContent).toBe('✓');
    expect(document.querySelector('[data-run="desk-skills"] span span').textContent).toBe('✕');
    expect(document.querySelector('[data-run="desk-skills"] pre').textContent).toBe('levers: desk-skills\'s Phase 0 levers row is not auto');
    // One repo refused, so nothing reads as recorded, and the headline names only that repo.
    expect(document.querySelector('[data-recorded]')).toBeNull();
    expect(document.querySelector('[data-outcome="failed"] span').textContent).toBe('Nothing was recorded for codex in desk-skills.');
    // Running it again runs levers decide only where it wasn't recorded, keeping ai-agents' ✓.
    answers['acme__desk-skills'].decide = { exit: 0, stdout: 'levers: decide ok\n', stderr: '' };
    press('Turn off in 2 repos…');
    fireEvent.click(within(document.querySelector('[data-confirm]')).getByRole('button', { name: 'Turn off in 2 repos' }));
    await waitFor(() => expect(document.querySelector('[data-recorded]')).toBeTruthy());
    expect(s.posts.slice(2).map((p) => p.url)).toEqual(['/api/repos/acme__desk-skills/levers']);
    expect([...document.querySelectorAll('[data-run][data-ok]')].map((x) => x.dataset.run)).toEqual(['ai-agents', 'desk-skills']);
  });

  it('off everywhere recorded in one repo keeps each result and the retry once a read drops the item', async () => {
    const s = server({ 'acme__desk-skills': { decide: { exit: 1, stdout: '', stderr: 'levers: desk-skills\'s lever log could not be written' } } });
    const { rerender } = render(<Inbox get={s.get} snapshot={snapshot} go={vi.fn()} />);
    await waitFor(() => expect(document.querySelector('[data-lever-detail]')).toBeTruthy());
    choose('Turn codex off everywhere');
    press('Turn off in 2 repos…');
    fireEvent.click(within(document.querySelector('[data-confirm]')).getByRole('button', { name: 'Turn off in 2 repos' }));
    await waitFor(() => expect(document.querySelector('[data-outcome="failed"]')).toBeTruthy());
    // ai-agents' override spent the item, so the next build's read no longer lists it.
    s.get.mockImplementation(async (url, o) => (o?.method === 'POST' ? json({ exit: 0, stdout: 'levers: decide ok\n', stderr: '' }) : json({ ...LIST, items: [] })));
    rerender(<Inbox get={s.get} snapshot={{ ...snapshot, levers: { built: { as_of: new Date().toISOString() } } }} go={vi.fn()} />);
    await waitFor(() => expect(s.get.mock.calls.filter(([, o]) => o?.method !== 'POST').length).toBeGreaterThan(1));
    await act(async () => {});
    expect(document.querySelector('[data-run="ai-agents"]').hasAttribute('data-ok')).toBe(true);
    expect(document.querySelector('[data-outcome="failed"]')).toBeTruthy();
  });

  it('a decision on a pair offers no Undo: levers undo takes one lever', async () => {
    const pair = { ...CODEX, id: 'lever:ai-agents:codex+effort:', key: 'codex+effort', lever: 'codex+effort', pair: true, everywhere: null, question: 'codex+effort in ai-agents needs your decision' };
    const s = server();
    s.get.mockImplementation(async (url, o) => (o?.method === 'POST' ? json({ exit: 0, stdout: 'levers: ok\n', stderr: '' }) : json({ ...LIST, items: [pair] })));
    await open(s);
    choose('Keep codex\\+effort off in ai-agents');
    press('Keep it off');
    await waitFor(() => expect(document.querySelector('[data-recorded]')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Undo this decision' })).toBeNull();
  });

  it('DS-2035 AC2 a lever with two questions shows both, its latest check, and a command to copy beside the choices', async () => {
    const RESET = 'node ~/.claude/desk/bin/levers-evaluate.mjs --recount --accept-reset';
    const card = { ...CODEX, asks: [{ at: new Date(Date.now() - 3_600_000).toISOString(), text: 'counted again' }, { at: CODEX.since, text: 'held for harm' }],
      checks: [{ head: 'Latest check, 26 Dec', text: 'Held. Too few audits.' }], commands: [{ title: 'Count it on today’s code', does: 'Keeps testing codex.', command: RESET }] };
    const s = server();
    s.get.mockImplementation(async () => json({ ...LIST, items: [card] }));
    await open(s);
    expect([...document.querySelectorAll('[data-evidence]')].map((e) => e.textContent)).toEqual(['Asked 1h 0m agocounted again', 'Asked 1d 9h agoheld for harm']);
    expect(document.querySelector('[data-checks]').textContent).toBe('Latest check, 26 Dec: Held. Too few audits.');
    const commands = document.querySelector('[data-commands]');
    expect(commands.querySelector('code').textContent).toBe(RESET);
    expect(within(commands).getByRole('button', { name: `Copy ${RESET}` })).toBeTruthy();
    expect([...document.querySelectorAll('input[type="radio"]')].map((r) => r.value)).toEqual(['off', 'trial', 'everywhere']);
  });

  it('DS-2035 a question asked after the card was marked read makes it New again', async () => {
    const first = { at: CODEX.since, text: 'held for harm' };
    const card = { ...CODEX, asks: [first] };
    const s = server();
    s.get.mockImplementation(async () => json({ ...LIST, items: [card] }));
    await open(s);
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read: codex' }));
    expect(screen.getByRole('button', { name: 'Mark as unread: codex' })).toBeTruthy();
    const more = { ...card, asks: [{ at: new Date().toISOString(), text: 'counted again' }, first] };
    await act(async () => { client.setQueryData(['/api/inbox'], (held) => ({ ...held, body: { ...LIST, items: [more] } })); });
    expect(screen.getByRole('button', { name: 'Mark as read: codex' })).toBeTruthy();
  });

  it('AC10 Undo this decision runs levers undo and shows its output as written', async () => {
    const s = await open(server({ 'acme__ai-agents': { undo: { exit: 0, stdout: 'levers: ai-agents codex: put back to trial\n', stderr: '' } } }));
    choose('Keep codex off in ai-agents');
    press('Keep it off');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo this decision' })).toBeTruthy());
    press('Undo this decision');
    await waitFor(() => expect(document.querySelector('[data-undo-out="ok"]')).toBeTruthy());
    expect(s.posts.at(-1)).toEqual({ url: '/api/repos/acme__ai-agents/levers', body: { op: 'undo', lever: 'codex' } });
    expect(document.querySelector('[data-undo-out] span').textContent).toBe('Ran levers undo ai-agents codex');
    expect(document.querySelector('[data-undo-out] pre').textContent).toBe('levers: ai-agents codex: put back to trial');
    expect(document.querySelector('[data-recorded]')).toBeNull();
  });

  it('the same answer after an undo runs levers decide again, never the undone run', async () => {
    const s = await open();
    choose('Keep codex off in ai-agents');
    press('Keep it off');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo this decision' })).toBeTruthy());
    press('Undo this decision');
    await waitFor(() => expect(document.querySelector('[data-undo-out="ok"]')).toBeTruthy());
    choose('Keep codex off in ai-agents');
    press('Keep it off');
    await waitFor(() => expect(document.querySelector('[data-recorded]')).toBeTruthy());
    expect(s.posts.map((p) => p.body.op)).toEqual(['decide', 'undo', 'decide']);
  });

  it('AC12 a decide that exits non-zero: the item stays, nothing reads as recorded, and the error shows as written', async () => {
    await open(server({ 'acme__ai-agents': { decide: { exit: 1, stdout: '', stderr: 'levers: ai-agents\'s lever log could not be written' } } }));
    choose('Keep codex off in ai-agents');
    press('Keep it off');
    await waitFor(() => expect(document.querySelector('[data-outcome="failed"]')).toBeTruthy());
    await act(async () => {});
    expect(document.querySelector('[data-recorded]')).toBeNull();
    expect(document.querySelector(`[data-item="${CODEX.id}"]`)).toBeTruthy();
    expect(document.querySelector('[data-outcome="failed"] pre').textContent).toBe('levers: ai-agents\'s lever log could not be written');
  });
});
