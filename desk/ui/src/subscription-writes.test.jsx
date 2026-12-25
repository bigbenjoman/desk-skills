import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Usage } from './usage.jsx';
import { json } from './test-server.js';

// Every Claude login write from Usage & costs, through a stub server that records each request and
// answers it as desk-env would, its refusals as written: a subscription's own page and the Add dialog.
const NOW = new Date(2026, 10, 29, 10, 5).getTime();
const RESET = new Date(2026, 11, 1, 8, 0).getTime();
const reading = (d7) => ({ five_hour: { pct: 30, resets_at: RESET }, seven_day: { pct: d7, resets_at: RESET }, at: NOW, none: [] });
const sub = (name, email, more = {}) => ({ name, email, label: email, plan: 'Max 5x', folder: `~/.claude-logins/${name}`, badge: 'Unused',
  is_default: false, is_fallback: false, off: false, pinned: [], workers: 0, reading: reading(12), limit: null, ...more });
const repo = (name, email, more = {}) => ({ slug: `studia__${name}`, name, email, source: 'row', known: true, on: null, workers: 0, ready: 0, ...more });

function subscriptions({ work3 = {} } = {}) {
  return {
    claude: [
      sub('default', 'ben@studia.example', { plan: 'Max 20x', folder: '~/.claude', badge: 'Default', is_default: true, reading: reading(88) }),
      sub('work-2', 'ops@studia.example', { badge: 'Pinned · 2 repos', pinned: ['studia-web', 'ai-agents'] }),
      sub('work-3', 'ben@personal.example', { plan: 'Pro', reading: null, ...work3 }),
    ],
    codex: [sub('default', 'ben@studia.example', { plan: 'Pro', folder: '~/.codex', badge: 'Default', is_default: true })],
    default_email: 'ben@studia.example',
    fallback: null,
    repos: [
      repo('ai-agents', 'ops@studia.example', { on: 'work-2' }),
      repo('desk-skills', 'ben@studia.example', { source: 'default', on: 'default' }),
      repo('studia-web', 'ops@studia.example', { on: 'work-2' }),
      repo('studia-zendesk', 'ben@studia.example', { source: 'default', on: 'default' }),
    ],
    waiting: [],
    probe_every_ms: 300000,
  };
}
const snapshotOf = (subs) => ({ at: new Date(NOW).toISOString(), rev: 1, repos: [], tickets: {}, subscriptions: subs });

// The numbered rows of GET /api/subscriptions: the three Claude logins, then the Codex one.
const NUMBER = { default: 1, 'work-2': 2, 'work-3': 3, codex: 4 };
const rowOf = (name, rule = 'unused') => ({ n: NUMBER[name], kind: name === 'codex' ? 'codex' : 'claude', name: name === 'codex' ? 'default' : name, account: `${name}@studia.example`, plan: null, model: null, coding: null, reviews: null,
  coding_repos: [], reviews_repos: [], rule, unusable: null, reading: { ...reading(12), monthly: null, none: ['monthly'] }, workers: null, limit: null, plan_label: name === 'codex' ? 'Codex' : 'Claude Max', model_label: 'n/a', pool: NUMBER[name] });

// The server: `answer(url, body)` picks each write's reply; every write is kept as [url, body]. A read of the
// list or of one subscription answers its rows, and Usage's own costs read as a server with none to show.
function server(answer, rows = Object.keys(NUMBER).map((k) => rowOf(k))) {
  const calls = [];
  const get = vi.fn(async (url, opts) => {
    if (url.startsWith('/api/costs')) return json({ error: 'no costs in these tests' }, 503);
    if (url === '/api/subscriptions') return json({ file: 'x', exists: true, errors: [], subscriptions: rows, repos: [], bench: '' });
    const n = /^\/api\/subscriptions\/(\d+)$/.exec(url)?.[1];
    if (n) return json({ ...rows.find((r) => r.n === Number(n)), shared_with: [], routes_state: 'absent', routes: [] });
    const body = opts?.body ? JSON.parse(opts.body) : null;
    calls.push([url, body]);
    return answer(url, body) ?? json({ exit: 0, stdout: 'ok\n', stderr: '' });
  });
  return { get, calls };
}
const ok = (stdout = 'ok\n', more = {}) => json({ exit: 0, stdout, stderr: '', ...more });
const refused = (stderr, exit = 1) => json({ exit, stdout: '', stderr }, 409);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const at = (name, subs, s, go) => <Usage snapshot={snapshotOf(subs)} path={`/usage/subscriptions/${NUMBER[name]}`} get={s.get} go={go} />;
// The page of the subscription `name`, once its row is read.
async function page(name, s, { subs = subscriptions(), go } = {}) {
  const r = render(at(name, subs, s, go));
  await waitFor(() => expect(document.querySelector('[data-account-title]')).toBeTruthy());
  return { ...r, redraw: (next) => r.rerender(at(name, next, s, go)) };
}
const card = () => document.querySelector('[data-account]');
const press = (name) => fireEvent.click(within(card()).getByRole('button', { name }));

const PINNED_OFF = 'logins: studia-web, ai-agents run on claude work-2, by their config\'s Subscription row: move them to another subscription first (desk-env subscription set <slug> <default|email>)\n';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('a subscription\'s page', () => {
  it('AC3 Make default asks first, naming the repos that move and the command, and runs nothing until confirmed', async () => {
    const s = server(() => ok('claude work-2: default; default: unused\n'));
    await page('work-2', s);
    press('Make default');
    const ask = within(card()).getByRole('group', { name: 'Make work-2 the default Claude subscription?' });
    expect(ask.textContent).toContain('desk-skills and studia-zendesk run on the default, so they move to ops@studia.example at their next pass. Pinned repos stay where they are. default (ben@studia.example) becomes unused.');
    expect(ask.textContent).toContain('Runs: desk-env logins default claude work-2');
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Keep the current default' }));
    expect(s.calls).toEqual([]);
    press('Keep the current default');
    expect(within(card()).queryByRole('group')).toBe(null);
    expect(s.calls).toEqual([]);
    press('Make default');
    press('Make work-2 the default');
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'default', tool: 'claude', name: 'work-2' }]]);
  });

  it('the default is not offered Make default', async () => {
    await page('default', server(() => null));
    expect(within(card()).queryByRole('button', { name: 'Make default' })).toBe(null);
  });

  it('AC4 Turn off runs desk-env logins set claude work-3 off, and the page offers to turn it back on once the stream says so', async () => {
    const s = server(() => ok('claude work-3: off\n'));
    const { redraw } = await page('work-3', s);
    const wide = within(card()).getByRole('button', { name: 'Turn off' }).className;
    press('Turn off');
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'set', tool: 'claude', name: 'work-3', rule: 'off' }]]);
    expect(card().querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins set claude work-3 off');
    // AC12: the change stream's next snapshot redraws it, the middle button as wide as it was.
    redraw(subscriptions({ work3: { off: true, badge: 'Off' } }));
    const back = within(card()).getByRole('button', { name: 'Set to unused' });
    expect([back.className === wide, wide.includes('min-w-28')]).toEqual([true, true]);
  });

  it('a subscription set off says so', async () => {
    await page('work-3', server(() => null, [rowOf('work-3', 'off')]), { subs: subscriptions({ work3: { off: true } }) });
    expect(within(card()).getByText('Off')).toBeTruthy();
    expect(card().querySelector('[data-decision]').textContent).toBe('Not used: off');
  });

  it('AC5 Turn off on a pinned subscription shows desk\'s refusal naming both repos as written', async () => {
    const s = server(() => refused(PINNED_OFF));
    await page('work-2', s);
    press('Turn off');
    await flush();
    expect(within(card()).getByRole('alert').textContent).toBe(`Couldn't turn off work-2${PINNED_OFF.trim()}`);
    expect(card().querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins set claude work-2 off · refused');
  });

  it('AC6 Remove… on a pinned subscription reads the refusal with the repos, and what ran', async () => {
    const s = server(() => refused(PINNED_OFF));
    const go = vi.fn();
    await page('work-2', s, { go });
    press('Remove…');
    const ask = within(card()).getByRole('group', { name: "Remove work-2 from desk's list?" });
    expect(ask.textContent).toContain("Removing takes it out of desk's list only. Its folder and sign-in stay on this computer.");
    expect(s.calls).toEqual([]);
    press('Remove work-2');
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'remove', tool: 'claude', name: 'work-2' }]]);
    expect(within(card()).getByRole('alert').textContent)
      .toBe("Couldn't remove work-2studia-web and ai-agents are pinned to it. Pin them to another subscription first, then remove it.");
    expect(card().querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins remove claude work-2 · refused');
    expect(go).not.toHaveBeenCalled();
  });

  it('Remove… that took goes back to the list, which says so once', async () => {
    const s = server(() => ok('claude work-3: removed\n'));
    let path = '/usage/subscriptions/3';
    const draw = () => <Usage snapshot={snapshotOf(subscriptions())} path={path} get={s.get} go={(to) => { path = to; }} />;
    const { rerender } = render(draw());
    await waitFor(() => expect(document.querySelector('[data-account-title]')).toBeTruthy());
    press('Remove…');
    press('Remove work-3');
    await flush();
    expect(path).toBe('/usage/subscriptions');
    rerender(draw());
    expect((await screen.findByText(/^work-3 is out of desk's list/)).textContent).toBe("work-3 is out of desk's list. Its folder and sign-in stay on this computer.");
    path = '/usage/bills';
    rerender(draw());
    path = '/usage/subscriptions';
    rerender(draw());
    await screen.findByRole('heading', { name: 'Subscriptions' });
    expect(screen.queryByText(/out of desk's list/)).toBe(null);
  });

  it('Remove… refused for another reason shows desk\'s refusal as written, even with repos pinned', async () => {
    const DEFAULT = 'logins: claude work-2 is the Claude default: make another subscription the default first (desk-env logins default claude <name>)\n';
    await page('work-2', server(() => refused(DEFAULT)));
    press('Remove…');
    press('Remove work-2');
    await flush();
    expect(within(card()).getByRole('alert').textContent).toBe(`Couldn't remove work-2${DEFAULT.trim()}`);
  });

  it('the default set off is turned back on by making it the default again', async () => {
    const s = server(() => ok('claude default: default\n'));
    const subs = subscriptions();
    subs.claude[0] = { ...subs.claude[0], off: true, badge: 'Off' };
    await page('default', s, { subs });
    expect(within(card()).queryByRole('button', { name: 'Set to unused' })).toBe(null);
    press('Turn on');
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'default', tool: 'claude', name: 'default' }]]);
    expect(card().querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins default claude default');
  });

  it('a Codex subscription\'s page has no write controls, though a Claude login has its name', async () => {
    await page('codex', server(() => null));
    expect(document.querySelector('[data-card-actions]')).toBe(null);
  });
});

describe('adding a subscription', () => {
  const ADD = { name: 'login-4', folder: '~/.claude-logins/login-4', command: 'CLAUDE_CONFIG_DIR=~/.claude-logins/login-4 claude', then: '/login', opened: true, wait_ms: 600000 };
  // The Add subscription dialog with Claude chosen: its sign-in's state is the body's data-claude-add.
  const open = async (s) => {
    render(<Usage snapshot={snapshotOf(subscriptions())} path="/usage/subscriptions" get={s.get} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add subscription' }));
    const d = screen.getByRole('dialog', { name: 'Add a subscription' });
    expect(s.calls).toEqual([]);
    fireEvent.click(within(d).getByRole('radio', { name: /Claude/ }));
    await flush();
    return d;
  };
  const stateOf = (d) => d.querySelector('[data-claude-add]').dataset.claudeAdd;

  it('AC8 the sheet shows the sign-in command and that Desk opens Terminal for it, which the server did', async () => {
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : null));
    const sheet = await open(s);
    expect(s.calls[0]).toEqual(['/api/logins', { op: 'add', tool: 'claude' }]);
    expect(sheet.textContent).toContain('CLAUDE_CONFIG_DIR=~/.claude-logins/login-4 claude');
    expect(sheet.textContent).toContain('Signing in happens in Terminal. Desk opens it for you.');
    expect(sheet.textContent).toContain('Run this in Terminal, then type /login in Claude Code');
  });

  it('AC9 while the sign-in runs, the sheet waits and checks', async () => {
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : b?.op === 'check' ? json({ name: 'login-4', folder: ADD.folder, state: 'waiting', since: NOW }) : null));
    const sheet = await open(s);
    expect(stateOf(sheet)).toBe('waiting');
    expect(sheet.textContent).toContain('Waiting for you to sign in…');
    expect(sheet.textContent).toContain('Checking every 5 s · 0s so far · stops after 10 min');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await flush();
    expect(s.calls.at(-1)).toEqual(['/api/logins', { op: 'check', tool: 'claude', name: 'login-4' }]);
    expect(stateOf(sheet)).toBe('waiting');
  });

  it('AC10 once signed in, the sheet says so and that it is added as unused', async () => {
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD)
      : json({ name: 'login-4', folder: ADD.folder, state: 'signed-in', email: 'new@studia.example', plan: 'Max 5x', ran: 'desk-env logins pin claude login-4' })));
    const sheet = await open(s);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await flush();
    expect(stateOf(sheet)).toBe('signed-in');
    expect(sheet.textContent).toContain('Signed in');
    expect(sheet.textContent).toContain('new@studia.example');
    expect(sheet.textContent).toContain("It's added as unused: nothing runs on it until you make it the default or pin a repo to it.");
    expect(sheet.querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins pin claude login-4');
  });

  it('AC11 a sign-in that times out says so', async () => {
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : json({ name: 'login-4', folder: ADD.folder, state: 'failed', why: 'timeout' })));
    const sheet = await open(s);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await flush();
    expect(stateOf(sheet)).toBe('failed');
    expect(within(sheet).getByRole('alert').textContent).toBe("No sign-in after 10 minutes~/.claude-logins/login-4 isn't signed in yet. Run the command again, type /login, then check.");
  });

  it.each([
    ['one of yours', { email: 'ben@studia.example', same_as: 'work-1' }, 'Same account as work-1login-4 is signed in to ben@studia.example, which work-1 already uses. Sign in with a different account.'],
    ["another owner's, unnamed", { email: null, same_as: null }, "Same account as another owner's subscriptionlogin-4 is signed in to an account that another owner's subscription already uses. Sign in with a different account."],
  ])('DS-1884 AC3 a sign-in to an account already in use says whose: %s', async (_, who, said) => {
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : json({ name: 'login-4', folder: ADD.folder, state: 'failed', why: 'same', ...who })));
    const sheet = await open(s);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await flush();
    expect(within(sheet).getByRole('alert').textContent).toBe(said);
  });

  it('AC11 a sign-in that fails shows desk\'s output as written', async () => {
    const out = 'logins: claude login-4 could not be checked: claude exited 1\n';
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : json({ name: 'login-4', folder: ADD.folder, state: 'failed', why: 'check', exit: 1, stdout: '', stderr: out })));
    const sheet = await open(s);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await flush();
    expect(within(sheet).getByRole('alert').textContent).toBe(`Couldn't add the subscription${out.trim()}`);
  });
});
