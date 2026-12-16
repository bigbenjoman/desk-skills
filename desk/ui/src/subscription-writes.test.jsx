import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Usage } from './usage.jsx';
import { json } from './test-server.js';

// Every subscription write from Usage & costs, through a stub server that records each request and
// answers it as desk-env would, its refusals as written.
const NOW = new Date(2026, 10, 29, 10, 5).getTime();
const NEXT = new Date(2026, 10, 29, 10, 11).toISOString();
const RESET = new Date(2026, 11, 1, 8, 0).getTime();
const reading = (d7) => ({ five_hour: { pct: 30, resets_at: RESET }, seven_day: { pct: d7, resets_at: RESET }, at: NOW, none: [] });
const sub = (name, email, more = {}) => ({ name, email, label: email, plan: 'Max 5x', folder: `~/.claude-logins/${name}`, badge: 'Unused',
  is_default: false, is_fallback: false, off: false, pinned: [], workers: 0, reading: reading(12), limit: null, ...more });
const repo = (name, email, more = {}) => ({ slug: `studia__${name}`, name, email, source: 'row', known: true, on: null, workers: 0, ready: 0, ...more });

function subscriptions({ work3 = {}, work2 = {}, deskSkills = {} } = {}) {
  return {
    claude: [
      sub('default', 'ben@studia.example', { plan: 'Max 20x', folder: '~/.claude', badge: 'Default', is_default: true, reading: reading(88) }),
      sub('work-2', 'ops@studia.example', { badge: 'Pinned · 2 repos', pinned: ['studia-web', 'ai-agents'], ...work2 }),
      sub('work-3', 'ben@personal.example', { plan: 'Pro', reading: null, ...work3 }),
    ],
    codex: [sub('default', 'ben@studia.example', { plan: 'Pro', folder: '~/.codex', badge: 'Default', is_default: true })],
    default_email: 'ben@studia.example',
    fallback: null,
    repos: [
      repo('ai-agents', 'ops@studia.example', { on: 'work-2' }),
      repo('desk-skills', 'ben@studia.example', { source: 'default', on: 'default', ...deskSkills }),
      repo('studia-web', 'ops@studia.example', { on: 'work-2' }),
      repo('studia-zendesk', 'ben@studia.example', { source: 'default', on: 'default' }),
    ],
    waiting: [],
    probe_every_ms: 300000,
  };
}
const snapshotOf = (subs) => ({ at: new Date(NOW).toISOString(), rev: 1, repos: [], tickets: {}, subscriptions: subs });

// The server: `answer(url, body)` picks each reply; every write is kept as [url, body]. Usage's own
// costs read is answered as a server with no costs to show, and not kept: it writes nothing.
function server(answer) {
  const calls = [];
  const get = vi.fn(async (url, opts) => {
    if (url.startsWith('/api/costs')) return json({ error: 'no costs in these tests' }, 503);
    const body = opts?.body ? JSON.parse(opts.body) : null;
    calls.push([url, body]);
    return answer(url, body) ?? json({ exit: 0, stdout: 'ok\n', stderr: '' });
  });
  return { get, calls };
}
const ok = (stdout = 'ok\n', more = {}) => json({ exit: 0, stdout, stderr: '', ...more });
const refused = (stderr, exit = 1) => json({ exit, stdout: '', stderr }, 409);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const draw = (subs, s) => render(<Usage snapshot={snapshotOf(subs)} path="/usage" get={s.get} />);
const card = (name) => document.querySelector(`[data-sub="${name}"]`);
const menu = (repoName) => screen.getByRole('combobox', { name: `Subscription for ${repoName}` });

const PINNED_OFF = 'logins: studia-web, ai-agents run on claude work-2, by their config\'s Subscription row: move them to another subscription first (desk-env subscription set <slug> <default|email>)\n';
const OFF_PIN = "desk-env subscription set: ben@personal.example is off (claude work-3), so desk starts no new work on it: set it unused first (desk-env logins set claude work-3 unused); studia__studia-web's config is unchanged\n";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('a repo\'s subscription menu', () => {
  it('AC1 picking a pin runs desk-env subscription set and says it moves from the next pass, with Undo ⌘Z', async () => {
    const s = server(() => ok('studia__desk-skills: Subscription ops@studia.example (was default)\n', { next_pass_at: NEXT }));
    draw(subscriptions(), s);
    const m = menu('desk-skills');
    expect(within(m).getByRole('option', { name: 'Pin to ops@studia.example · work-2 · 7d 12%' })).toBeTruthy();
    fireEvent.change(m, { target: { value: 'pin:ops@studia.example' } });
    await flush();
    expect(s.calls).toEqual([['/api/repos/studia__desk-skills/subscription', { to: 'ops@studia.example' }]]);
    const row = document.querySelector('[data-picked="desk-skills"]');
    expect(within(row).getByRole('status').textContent).toMatch(/^✓desk-skills now runs on ops@studia\.example from its next pass \(10:11\)\.Undo ⌘Z$/);
    expect(row.querySelector('[data-ran]').textContent).toBe('Ran: desk-env subscription set studia__desk-skills ops@studia.example');
  });

  it('AC2 ⌘Z sets desk-skills back to the default with the same command', async () => {
    const s = server(() => ok('x\n', { next_pass_at: NEXT }));
    draw(subscriptions(), s);
    const m = menu('desk-skills');
    m.focus();
    fireEvent.change(m, { target: { value: 'pin:ops@studia.example' } });
    await flush();
    // Focus stays on the menu after a pick, and ⌘Z there undoes it.
    fireEvent.keyDown(m, { key: 'z', metaKey: true });
    await flush();
    expect(s.calls.map((c) => c[1])).toEqual([{ to: 'ops@studia.example' }, { to: 'default' }]);
    expect(s.calls[1][0]).toBe('/api/repos/studia__desk-skills/subscription');
    const row = document.querySelector('[data-picked="desk-skills"]');
    expect(within(row).getByRole('status').textContent).toBe("✓desk-skills now runs on this computer's default from its next pass (10:11).");
    // An undo's own result offers no undo, and ⌘Z does nothing more.
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await flush();
    expect(s.calls.length).toBe(2);
  });

  it('⌘Z undoes nothing on the Bills tab, where the pick and its Undo are not shown', async () => {
    const s = server(() => ok('x\n', { next_pass_at: NEXT }));
    const { rerender } = draw(subscriptions(), s);
    fireEvent.change(menu('desk-skills'), { target: { value: 'pin:ops@studia.example' } });
    await flush();
    rerender(<Usage snapshot={snapshotOf(subscriptions())} path="/usage/bills" get={s.get} />);
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await flush();
    expect(s.calls.map((c) => c[1].to)).toEqual(['ops@studia.example']);
  });

  it('AC2 the Undo button does the same', async () => {
    const s = server(() => ok('x\n'));
    draw(subscriptions(), s);
    fireEvent.change(menu('desk-skills'), { target: { value: 'pin:ops@studia.example' } });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^Undo/ }));
    await flush();
    expect(s.calls.map((c) => c[1].to)).toEqual(['ops@studia.example', 'default']);
  });

  it('AC7 picking an off subscription shows desk\'s refusal as written, and the repo\'s subscription is unchanged', async () => {
    const s = server(() => refused(OFF_PIN, 4));
    draw(subscriptions({ work3: { off: true, badge: 'Off' } }), s);
    const m = menu('studia-web');
    expect(within(m).getByRole('option', { name: 'ben@personal.example · work-3 · off' })).toBeTruthy();
    fireEvent.change(m, { target: { value: 'pin:ben@personal.example' } });
    await flush();
    expect(s.calls).toEqual([['/api/repos/studia__studia-web/subscription', { to: 'ben@personal.example' }]]);
    const row = document.querySelector('[data-picked="studia-web"]');
    expect(within(row).getByRole('alert').textContent).toBe(`Couldn't change studia-web's subscription${OFF_PIN.trim()}`);
    expect(row.querySelector('[data-ran]').textContent).toBe('Ran: desk-env subscription set studia__studia-web ben@personal.example · refused');
    expect(m.value).toBe('pin:ops@studia.example');
    expect(document.querySelector('[data-repo="studia-web"]').textContent).toMatch(/ops@studia\.example/);
  });
});

describe('a subscription card', () => {
  it('AC3 Make default asks first, naming the repos that move and the command, and runs nothing until confirmed', async () => {
    const s = server(() => ok('claude work-2: default; default: unused\n'));
    draw(subscriptions(), s);
    expect(within(card('default')).queryByRole('button', { name: 'Make default' })).toBe(null);
    fireEvent.click(within(card('work-2')).getByRole('button', { name: 'Make default' }));
    const ask = within(card('work-2')).getByRole('group', { name: 'Make work-2 the default Claude subscription?' });
    expect(ask.textContent).toContain('desk-skills and studia-zendesk run on the default, so they move to ops@studia.example at their next pass. Pinned repos stay where they are. default (ben@studia.example) becomes unused.');
    expect(ask.textContent).toContain('Runs: desk-env logins default claude work-2');
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Keep the current default' }));
    expect(s.calls).toEqual([]);
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep the current default' }));
    expect(within(card('work-2')).queryByRole('group')).toBe(null);
    expect(s.calls).toEqual([]);
    fireEvent.click(within(card('work-2')).getByRole('button', { name: 'Make default' }));
    fireEvent.click(within(card('work-2')).getByRole('button', { name: 'Make work-2 the default' }));
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'default', tool: 'claude', name: 'work-2' }]]);
  });

  it('AC4 Turn off runs desk-env logins set claude work-3 off, and the card reads Off once the stream says so', async () => {
    const s = server(() => ok('claude work-3: off\n'));
    const { rerender } = draw(subscriptions(), s);
    fireEvent.click(within(card('work-3')).getByRole('button', { name: 'Turn off' }));
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'set', tool: 'claude', name: 'work-3', rule: 'off' }]]);
    expect(card('work-3').querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins set claude work-3 off');
    // AC12: the change stream's next snapshot redraws the card.
    rerender(<Usage snapshot={snapshotOf(subscriptions({ work3: { off: true, badge: 'Off' } }))} path="/usage" get={s.get} />);
    expect(card('work-3').textContent).toContain('Off');
    expect(card('work-3').textContent).toContain("desk won't pick it for new work.");
    expect(within(card('work-3')).getByRole('button', { name: 'Set to unused' })).toBeTruthy();
  });

  it('AC5 Turn off on a pinned subscription shows desk\'s refusal naming both repos as written, and the badge is unchanged', async () => {
    const s = server(() => refused(PINNED_OFF));
    draw(subscriptions(), s);
    fireEvent.click(within(card('work-2')).getByRole('button', { name: 'Turn off' }));
    await flush();
    expect(within(card('work-2')).getByRole('alert').textContent).toBe(`Couldn't turn off work-2${PINNED_OFF.trim()}`);
    expect(card('work-2').querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins set claude work-2 off · refused');
    expect(card('work-2').textContent).toContain('Pinned · 2 repos');
  });

  it('AC6 Remove… on a pinned subscription reads the refusal with the repos, and what ran', async () => {
    const s = server(() => refused(PINNED_OFF));
    draw(subscriptions(), s);
    fireEvent.click(within(card('work-2')).getByRole('button', { name: 'Remove…' }));
    const ask = within(card('work-2')).getByRole('group', { name: "Remove work-2 from desk's list?" });
    expect(ask.textContent).toContain("Removing takes it out of desk's list only. Its folder and sign-in stay on this computer.");
    expect(s.calls).toEqual([]);
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove work-2' }));
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'remove', tool: 'claude', name: 'work-2' }]]);
    expect(within(card('work-2')).getByRole('alert').textContent)
      .toBe("Couldn't remove work-2studia-web and ai-agents are pinned to it. Pin them to another subscription first, then remove it.");
    expect(card('work-2').querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins remove claude work-2 · refused');
  });

  it('Remove… refused for another reason shows desk\'s refusal as written, even with repos pinned', async () => {
    const DEFAULT = 'logins: claude work-2 is the Claude default: make another subscription the default first (desk-env logins default claude <name>)\n';
    const s = server(() => refused(DEFAULT));
    draw(subscriptions(), s);
    fireEvent.click(within(card('work-2')).getByRole('button', { name: 'Remove…' }));
    fireEvent.click(within(card('work-2')).getByRole('button', { name: 'Remove work-2' }));
    await flush();
    expect(within(card('work-2')).getByRole('alert').textContent).toBe(`Couldn't remove work-2${DEFAULT.trim()}`);
  });

  it('the default set off is turned back on by making it the default again', async () => {
    const s = server(() => ok('claude default: default\n'));
    const subs = subscriptions();
    subs.claude[0] = { ...subs.claude[0], off: true, badge: 'Off' };
    draw(subs, s);
    expect(within(card('default')).queryByRole('button', { name: 'Set to unused' })).toBe(null);
    fireEvent.click(within(card('default')).getByRole('button', { name: 'Turn on' }));
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'default', tool: 'claude', name: 'default' }]]);
    expect(card('default').querySelector('[data-ran]').textContent).toBe('Ran: desk-env logins default claude default');
  });

  it('a Codex card has no write controls', () => {
    draw(subscriptions(), server(() => null));
    expect(document.querySelectorAll('[data-card-actions]').length).toBe(3);
  });
});

describe('adding a subscription', () => {
  const ADD = { name: 'login-4', folder: '~/.claude-logins/login-4', command: 'CLAUDE_CONFIG_DIR=~/.claude-logins/login-4 claude', then: '/login', opened: true, wait_ms: 600000 };
  // The Add subscription dialog with Claude chosen: its sign-in's state is the body's data-claude-add.
  const open = async (s) => {
    draw(subscriptions(), s);
    fireEvent.click(screen.getByRole('button', { name: 'Add subscription' }));
    const d = screen.getByRole('dialog', { name: 'Add a subscription' });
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

  it('AC10 once signed in, the sheet says so and the new subscription shows as Unused from the stream', async () => {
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

  it('AC10 the next snapshot lists it as Unused', () => {
    const subs = subscriptions();
    subs.claude.push(sub('login-4', 'new@studia.example'));
    draw(subs, server(() => null));
    expect(card('login-4').textContent).toContain('Unused');
  });

  it('AC11 a sign-in that times out says so', async () => {
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : json({ name: 'login-4', folder: ADD.folder, state: 'failed', why: 'timeout' })));
    const sheet = await open(s);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await flush();
    expect(stateOf(sheet)).toBe('failed');
    expect(within(sheet).getByRole('alert').textContent).toBe("No sign-in after 10 minutes~/.claude-logins/login-4 isn't signed in yet. Run the command again, type /login, then check.");
  });

  it('AC11 a sign-in that fails shows desk\'s output as written', async () => {
    const out = 'logins: claude login-4 could not be checked: claude exited 1\n';
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : json({ name: 'login-4', folder: ADD.folder, state: 'failed', why: 'check', exit: 1, stdout: '', stderr: out })));
    const sheet = await open(s);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await flush();
    expect(within(sheet).getByRole('alert').textContent).toBe(`Couldn't add the subscription${out.trim()}`);
  });

  it('the menu\'s Add subscription… opens the dialog, whose Claude starts a sign-in', async () => {
    const s = server((url, b) => (b?.op === 'add' ? ok('', ADD) : null));
    draw(subscriptions(), s);
    fireEvent.change(menu('studia-web'), { target: { value: 'add' } });
    await flush();
    const d = screen.getByRole('dialog', { name: 'Add a subscription' });
    expect(s.calls).toEqual([]);
    fireEvent.click(within(d).getByRole('radio', { name: /Claude/ }));
    await flush();
    expect(s.calls).toEqual([['/api/logins', { op: 'add', tool: 'claude' }]]);
  });
});
