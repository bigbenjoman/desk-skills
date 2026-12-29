import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from './test-server.js';
import { VisitState } from './kept.js';
import { NO_FILES, NO_PR, PrTab, TicketPage, stageOf, stateLine } from './ticket.jsx';

const at = (h, m) => new Date(2026, 10, 26, h, m).toISOString();
const SNAP = { at: at(10, 8), repos: [{ id: 'bigbenjoman__desk-skills', slug: 'bigbenjoman__desk-skills', name: 'desk-skills', jira_browse: 'https://jira.example.net/browse/' }] };

// DS-676 as the server's ticket read gives it, running at stage 4/9 Verify since 09:53.
const DS676 = {
  key: 'DS-676', repo: 'desk-skills', gh_repo: 'bigbenjoman/desk-skills', jira_browse: 'https://jira.example.net/browse/',
  state: 'running', group: 'running', type: 'Story', size: 'M', lane: 'A', pos: 1, places: 24,
  title: 'desk-pr: a saved-canvas PR shows one stitched image per board and theme, with every breakpoint and its PASS/FAIL table',
  stage: { label: '4/9 verify', at: at(9, 53) }, passes: { live: true, last: at(10, 5), next: at(10, 15), merges: true }, question: null, open_questions: 0, hold: null, behind: [], wait: null,
  collides: ['SV-4017'], fix: null, stuck: null, failed_why: null, merged_at: null, pr: null,
  schedule: [{ label: 'Starts', text: 'running now', note: null }, { label: 'Ships', text: 'today 13:03', note: 'could run to today 17:10 (1 run in 5 is later)' },
    { label: 'Based on', text: '29 merged size M tickets in desk-skills · typical 5.3 h spawn to merge, 4 in 5 within 12.7 h', note: null }],
  lane_reason: 'The change stays inside skills/desk-pr and its tests, and no production surface or shared config moves.',
  files: ['skills/desk-pr/scripts/stitch.mjs', 'skills/desk-pr/references/screenshots.md'], blocks: ['DS-679'],
  worker: { branch: 'feat/DS-676-stitched-canvas-pr-images', worktree: '~/studia/desk-skills-worktrees/DS-676', port: '4831', subscription: 'ben@studia.example',
    model: 'opus', effort: 'high', session_id: '9f2c1e7a-44b0-4c1d-9a1e-0c5b7d2e1f00', log: '~/.desk-autopilot/bigbenjoman__desk-skills/logs/DS-676.log' },
};

function open(ticket, { path = `/t/desk-skills/${ticket.key}`, pr = null, jira = null, routes = {} } = {}) {
  const get = vi.fn(async (url) => {
    if (url === `/api/repos/${SNAP.repos[0].slug}/tickets/${ticket.key}`) return json(ticket);
    if (url.endsWith('/pr') && pr) return json(pr);
    if (url.endsWith('/jira') && jira) return json(jira);
    return json({ error: { code: 'not_found', message: 'No such route.' } }, 404);
  });
  const go = vi.fn();
  render(<TicketPage path={path} go={go} snapshot={SNAP} get={get} routes={routes} />);
  return { get, go };
}
const line = () => document.querySelector('[data-state-line]').textContent;

afterEach(cleanup);

describe('the state line', () => {
  it('AC1: DS-676 running at stage 4/9 Verify since 09:53 moves without you', async () => {
    open(DS676);
    await screen.findByText(DS676.title);
    expect(line()).toBe('Moves without you: a worker is on it, stage 4/9 Verify since 09:53.');
  });

  // AC2: each state's sentence from screen-spec §6.1, with the ticket's own keys and times.
  const base = { ...DS676, stage: null };
  it.each([
    ['needs you', { state: 'needs', question: 'SV-3844 PR #2699 is an external-shape change with no live check possible.' },
      'Needs your answer: SV-3844 PR #2699 is an external-shape change with no live check possible.'],
    ['waiting', { state: 'waiting', behind: [{ key: 'DS-672', state: 'running', stage: '0/9' }] }, 'Moves by itself: behind DS-672 (running, stage 0/9).'],
    ['waiting behind a step of someone else\'s', { state: 'waiting', behind: [{ key: 'DS-672', state: 'needs', owner: 'Chris Anthony', stage: null }] }, 'Moves by itself: behind DS-672 (waiting on Chris Anthony).'],
    ['waiting', { state: 'waiting', routed: 'waiting on Sam Doe (infra owner) since 2026-12-08 10:00Z, routed to them in Jira' }, 'Not yours: waiting on Sam Doe (infra owner) since 2026-12-08 10:00Z, routed to them in Jira.'],
    ['merging', { state: 'merging', pr: { number: 658, draft: true } }, 'Merges by itself once green: #658 is draft and comes out of draft at the next pass.'],
    ['on checks', { state: 'checks', group: 'merging', pr: { number: 658, draft: true, need: 'draft · waiting on checks: re-run once after their run finishes as their failed logs name no file this PR changes, out of draft once green' } },
      'Merges by itself once green: #658: draft, waiting on checks: re-run once after their run finishes as their failed logs name no file this PR changes, out of draft once green.'],
    ['ready', { state: 'ready', wait: 'waits for DS-606 (collides)' }, 'Starts when a worker is free. Waits for DS-606 (collides).'],
    ['failed', { state: 'failed', failed_why: 'unit (node 24) still red after 2 fix tries' }, 'Stopped: unit (node 24) still red after 2 fix tries. Requeue or drop it in Inbox.'],
    ['done', { state: 'done', merged_at: at(9, 41), pr: { number: 651 } }, 'Merged at 09:41 as #651.'],
  ])('AC2: %s', (_, more, want) => {
    const l = stateLine({ ...base, ...more });
    expect(`${l.lead}${l.rest ? ` ${l.rest}` : ''}`).toBe(want);
  });

  describe('DS-1007 AC2 Answer in Inbox', () => {
    const NEEDS = { ...DS676, state: 'needs', stage: null, question: 'SV-3844 PR #2699 is an external-shape change with no live check possible.' };
    const INBOX = { inbox: () => null };

    it('DS-676 needing Ben carries Answer in Inbox, which opens its Inbox item', async () => {
      const { go } = open(NEEDS, { routes: INBOX });
      fireEvent.click(await screen.findByRole('button', { name: 'Answer in Inbox' }));
      expect(go).toHaveBeenCalledWith('/inbox/bigbenjoman__desk-skills/DS-676/parked');
      expect(line()).toBe(`Needs your answer: ${NEEDS.question}`);
    });

    it('a ticket that moves without Ben carries none', async () => {
      open(DS676, { routes: INBOX });
      await screen.findByText(DS676.title);
      expect(screen.queryByRole('button', { name: 'Answer in Inbox' })).toBeNull();
    });

    it('DS-1861: a ticket whose step is someone else\'s says it waits on them, wherever the page says its state, and carries none', async () => {
      const theirs = { ...NEEDS, group: 'fyi', owner: 'Chris Anthony', in_inbox: false, owner_need: "Which payload? This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira." };
      open(theirs, { routes: { ...INBOX, conversations: () => null } });
      await screen.findByText(DS676.title);
      expect(line()).toBe(`Waiting on Chris Anthony: ${theirs.owner_need}`);
      expect(document.querySelector('[data-key-row] [data-state]').textContent).toBe('Waiting on Chris Anthony');
      expect(document.querySelector('[data-state-line]').closest('tr').children[2].textContent).toBe('Waiting on Chris Anthony');
      expect(screen.queryByText(/needs you/i)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Answer in Inbox' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Open conversation' }).className).not.toContain('bg-primary');
    });

    it('DS-1861: a ticket needing Ben that the Inbox does not list itself carries none', async () => {
      open({ ...NEEDS, owner: null, in_inbox: false }, { routes: INBOX });
      await screen.findByText(DS676.title);
      expect(document.querySelector('[data-key-row] [data-state]').textContent).toBe('Needs you');
      expect(screen.queryByRole('button', { name: 'Answer in Inbox' })).toBeNull();
    });

    it('with no Inbox route yet, a ticket needing Ben carries none', async () => {
      open(NEEDS);
      await screen.findByText(DS676.title);
      expect(screen.queryByRole('button', { name: 'Answer in Inbox' })).toBeNull();
    });
  });

  it('a ticket waiting to start does not say it moves while passes are stopped', () => {
    const l = stateLine({ ...base, state: 'ready', wait: 'waits for DS-606 (collides)', passes: { live: false }, stopped: true });
    expect(`${l.lead}${l.rest ? ` ${l.rest}` : ''}`).toBe('Will not move until passes resume.');
  });

  it('a ticket waiting to start with the worker count at 0 says to raise it, not that a worker frees up', () => {
    const l = stateLine({ ...base, state: 'ready', wait: 'workers set to 0', passes: { live: true, workers: 0 }, stopped: false });
    expect(`${l.lead}${l.rest ? ` ${l.rest}` : ''}`).toBe('Will not start until the worker count is raised: workers are set to 0.');
  });
});

describe('the board\'s rows (DS-1880)', () => {
  const ROUTES = { repos: () => null, workers: () => null, decisions: () => null };
  const cells = () => [...document.querySelector('[data-state-line]').closest('tr').children].map((td) => td.textContent);

  it("the header names the ticket, then its Queue, title and status, and the Overview's first row says where it stands", async () => {
    const { go } = open(DS676, { routes: ROUTES });
    await screen.findByText(DS676.title);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('DS-676');
    expect(screen.getByRole('heading', { level: 2, name: DS676.title })).toBeTruthy();
    expect(document.querySelector('[data-key-row] [data-state]').textContent).toBe('Running');
    expect(cells()).toEqual(['desk-skills', '4/9 Verify', 'Running', 'Moves without you: a worker is on it, stage 4/9 Verify since 09:53.']);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'desk-skills' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review routing decisions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect worker' }));
    expect(go.mock.calls).toEqual([['/repos/bigbenjoman__desk-skills'], ['/decisions'], ['/workers/desk-skills/DS-676']]);
  });

  it('a ticket with no worker running offers none to inspect, and says its step', async () => {
    open({ ...DS676, state: 'ready', stage: null }, { routes: ROUTES });
    await screen.findByText(DS676.title);
    expect(cells().slice(1, 3)).toEqual(['Queued', 'Ready']);
    expect(screen.queryByRole('button', { name: 'Inspect worker' })).toBeNull();
  });

  it("a ticket that can't be read says why and gives none of its places a value", async () => {
    open(DS676, { path: '/t/desk-skills/DS-999', routes: ROUTES });
    expect((await screen.findByRole('alert')).textContent).toContain('No such route.');
    expect(document.querySelector('[data-state]')).toBeNull();
    expect(document.querySelector('[data-state-line]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Inspect worker' })).toBeNull();
  });

  it('a stage is its marker, a bare number or the step the state means', () => {
    expect([{ state: 'running', stage: '4/9 verify' }, { state: 'running', stage: 4 }, { state: 'needs', stage: null }, { state: 'merging', stage: 7 }, { state: 'done' }].map(stageOf))
      .toEqual(['4/9 Verify', 'Stage 4', null, 'Merge', 'Complete']);
  });
});

describe('the Overview tab', () => {
  it('AC3: shows the schedule, the verbatim lane reason, the files, the collisions and blockers, and the worker', async () => {
    open(DS676);
    await screen.findByText(DS676.title);
    expect(screen.getByText('running now')).toBeTruthy();
    expect(screen.getByText('today 13:03')).toBeTruthy();
    expect(screen.getByText(/^Based on 29 merged size M tickets in desk-skills/)).toBeTruthy();
    expect(screen.getByText('Why lane A')).toBeTruthy();
    expect(screen.getByText(DS676.lane_reason)).toBeTruthy();
    for (const f of DS676.files) expect(screen.getByText(f)).toBeTruthy();
    expect(screen.getByText('Never runs with')).toBeTruthy();
    expect(screen.getByText('SV-4017')).toBeTruthy();
    expect(screen.getByText('DS-679')).toBeTruthy();
    for (const v of [DS676.worker.branch, DS676.worker.worktree, '4831', 'ben@studia.example', 'opus · effort high', DS676.worker.session_id]) expect(screen.getByText(v)).toBeTruthy();
  });

  it('keeps the expanded file list when its history visit mounts again', async () => {
    const files = Array.from({ length: 25 }, (_, i) => `src/file-${i}.js`);
    const t = { ...DS676, files };
    const get = vi.fn(async (url) => url === `/api/repos/${SNAP.repos[0].slug}/tickets/${t.key}` ? json(t) : json({}));
    const entry = { values: {} };
    const draw = () => <VisitState.Provider value={entry.values}><TicketPage path={`/t/desk-skills/${t.key}`} go={vi.fn()} snapshot={SNAP} get={get} routes={{}} /></VisitState.Provider>;
    const first = render(draw());
    fireEvent.click(await screen.findByRole('button', { name: 'Show 5 more' }));
    expect(screen.getByText('src/file-24.js')).toBeTruthy();
    first.unmount();
    render(draw());
    expect(await screen.findByText('src/file-24.js')).toBeTruthy();
  });

  it('AC4: a ticket with no listed files says the worker decides scope', async () => {
    open({ ...DS676, files: [] });
    await screen.findByText(DS676.title);
    expect(screen.getByText(NO_FILES).textContent).toBe('No files listed. The worker decides scope.');
  });
});

describe('the PR & CI tab', () => {
  it('a ticket with no PR says when the worker opens one, and asks the server for none', async () => {
    const { get } = open(DS676, { path: '/t/desk-skills/DS-676/pr' });
    expect((await screen.findByText(NO_PR)).textContent).toBe('No PR yet. The worker opens one at stage 7/9 (PR).');
    expect(get.mock.calls.some(([u]) => u.endsWith('/pr'))).toBe(false);
  });

  it('shows the verdict and the checks, the failed row first with its job link, and expands its log', async () => {
    window.desk = { openExternal: vi.fn() };
    const job = 'https://github.com/bigbenjoman/desk-skills/actions/runs/1/job/9';
    const pr = { pr: { number: 652, title: 'fix: x', url: 'https://github.com/bigbenjoman/desk-skills/pull/652', state: 'OPEN', draft: false }, source: 'github', as_of: at(10, 7), note: null,
      verdict: { tone: 'warn', text: 'Blocked: install is red. Fix try 1 of 2 is running.' },
      checks: [{ name: 'install', status: 'failed', kind: 'required', job_id: '9', url: job }, { name: 'lint', status: 'passed', kind: 'required', job_id: '8', url: job.replace('/9', '/8') }] };
    const { get } = open({ ...DS676, pr: { number: 652, url: pr.pr.url } }, { path: '/t/desk-skills/DS-676/pr', pr });
    expect((await screen.findByText('Blocked:')).parentElement.textContent).toBe('Blocked: install is red. Fix try 1 of 2 is running.');
    const rows = [...document.querySelectorAll('[data-check]')].map((r) => r.dataset.check);
    expect(rows).toEqual(['failed', 'passed']);
    fireEvent.click(screen.getAllByText('Job')[0]);
    expect(window.desk.openExternal).toHaveBeenCalledWith(job);
    get.mockImplementation(async (url) => (url.endsWith('/jobs/9/log') ? json({ job: '9', lines: ['line 1', 'line 2'], as_of: at(10, 7) }) : json(pr)));
    fireEvent.click(screen.getByRole('button', { name: 'install' }));
    // The shared AsOf stamp, "◌" once past its freshness window (DS-1732 AC5).
    expect((await screen.findByText(/the last 2 lines/)).closest('[data-as-of]').textContent).toMatch(/^(◌ )?As of 10:07· the last 2 lines$/);
  });
});

describe('the Jira tab', () => {
  // SV-3844 as the server's Jira read gives it (desk-ui-jira.mjs), its HTML already sanitised.
  const SV = { ...DS676, key: 'SV-3844', title: 'Basket total rounds each line, not the order' };
  const comments = Array.from({ length: 5 }, (_, i) => ({ author: `Reviewer ${9 - i}`, at: at(9, 50 - i), html: `<p>comment ${9 - i}</p>` }));
  const READ = { state: 'ok', as_of: at(10, 7), issue: { key: 'SV-3844', type: 'Bug', status: 'In Progress', priority: 'High', assignee: 'Ben Lavender',
    summary: 'Basket total rounds each line, not the order', updated: at(9, 12), url: 'https://jira.example.net/browse/SV-3844', comments, comments_total: 8,
    description_html: '<p>Totals are off by a penny. See <a href="https://jira.example.net/browse/SV-3801" rel="noreferrer">SV-3801</a>.</p>' } };
  const path = '/t/desk-skills/SV-3844/jira';
  // The tab itself: the page's header above it carries the title and an Open in Jira of its own.
  const tab = () => document.querySelector('[data-jira-state]');

  it('AC1: shows the type, status, priority, assignee, summary, description, the last 5 comments, Open in Jira and As of', async () => {
    window.desk = { openExternal: vi.fn() };
    const { get } = open(SV, { path, jira: READ });
    expect((await screen.findByText('In Progress')).dataset.jiraStatus).toBe('');
    expect(get).toHaveBeenCalledWith(`/api/repos/${SNAP.repos[0].slug}/tickets/SV-3844/jira`);
    expect(screen.getByText('· Bug ·')).toBeTruthy();
    expect(screen.getByText('· Priority High · Assignee Ben Lavender')).toBeTruthy();
    expect(within(tab()).getByRole('heading', { name: READ.issue.summary })).toBeTruthy();
    expect(document.querySelector('[data-jira-description]').textContent).toBe('Totals are off by a penny. See SV-3801.');
    expect([...document.querySelectorAll('[data-jira-comment]')].map((c) => c.textContent.split(' ')[1])).toEqual(['9', '8', '7', '6', '5']);
    expect(screen.getByText('The last 5 of 8 comments. Open in Jira for the rest.')).toBeTruthy();
    expect(screen.getByText(/◌ As of 10:07/)).toBeTruthy();
    fireEvent.click(within(tab()).getByRole('button', { name: 'Open in Jira' }));
    expect(window.desk.openExternal).toHaveBeenCalledWith(READ.issue.url);
    fireEvent.click(screen.getByText('SV-3801'));
    expect(window.desk.openExternal).toHaveBeenLastCalledWith('https://jira.example.net/browse/SV-3801');
  });

  it('AC3: a parked JIRA COMMENT gate block reads 1 Jira write waits for your approval, with the block verbatim', async () => {
    const approve = { kind: 'jira-comment', target: 'SV-3844', body: 'Shipped in #2699: the basket total now rounds once, at the end.\n\n  Indented, kept.' };
    open({ ...SV, state: 'parked', approve }, { path, jira: READ });
    expect((await screen.findByText('1 Jira write waits for your approval')).tagName).toBe('B');
    const gate = document.querySelector('[data-jira-writes] [data-gate]');
    expect(within(gate).getByText('Jira comment on SV-3844')).toBeTruthy();
    expect(gate.querySelector('pre').textContent).toBe(approve.body);
    expect(within(gate).getByText('This is the exact text that will be posted.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve in Inbox' })).toBeNull();
  });

  it('DS-1007 AC3: a parked JIRA COMMENT on SV-3844 carries Approve in Inbox, which opens that item', async () => {
    const approve = { kind: 'jira-comment', target: 'SV-3844', body: 'Shipped in #2699: the basket total now rounds once, at the end.' };
    const { go } = open({ ...SV, state: 'parked', approve }, { path, jira: READ, routes: { inbox: () => null } });
    await screen.findByText('1 Jira write waits for your approval');
    fireEvent.click(within(tab()).getByRole('button', { name: 'Approve in Inbox' }));
    expect(go).toHaveBeenCalledWith('/inbox/bigbenjoman__desk-skills/SV-3844/parked');
    expect(within(tab()).getByRole('button', { name: 'Open in Jira' })).toBeTruthy();
  });

  it('DS-1007 AC3: with no parked Jira write, the tab carries no Approve in Inbox', async () => {
    open({ ...SV, state: 'parked', approve: { kind: 'pr-body', target: '#2699', body: 'x' } }, { path, jira: READ, routes: { inbox: () => null } });
    await screen.findByText('In Progress');
    expect(screen.queryByRole('button', { name: 'Approve in Inbox' })).toBeNull();
  });

  it('a failed read can be tried again from the tab', async () => {
    let n = 0;
    const down = { state: 'error', text: "Jira isn't answering, so SV-3844 can't be read. Try again in a minute." };
    const { get } = open(SV, { path, jira: READ });
    get.mockImplementation(async (url) => (url.endsWith('/jira') ? json(n++ ? READ : down) : json(SV)));
    expect((await screen.findByRole('alert')).textContent).toBe(`${down.text} Try again`);
    fireEvent.click(within(tab()).getByRole('button', { name: 'Try again' }));
    expect((await screen.findByText('In Progress')).dataset.jiraStatus).toBe('');
  });

  it('a parked write that is not a Jira one is not shown here', async () => {
    open({ ...SV, state: 'parked', approve: { kind: 'pr-body', target: '#2699', body: 'x' } }, { path, jira: READ });
    await screen.findByText('In Progress');
    expect(document.querySelector('[data-jira-writes]')).toBe(null);
  });

  it('AC4: a repo with no Jira site says so, with the GitHub issue link', async () => {
    window.desk = { openExternal: vi.fn() };
    const none = { state: 'none', text: 'studia-zendesk has no Jira site set, so tickets link to GitHub issues.', issue: { number: 212, url: 'https://github.com/acme/studia-zendesk/issues/212' } };
    open({ ...SV, key: 'issue-212', jira_browse: null }, { path: '/t/desk-skills/issue-212/jira', jira: none });
    expect((await screen.findByText(none.text, { exact: false })).textContent).toBe(`${none.text} Open issue #212 `);
    fireEvent.click(screen.getByRole('button', { name: 'Open issue #212' }));
    expect(window.desk.openExternal).toHaveBeenCalledWith(none.issue.url);
    expect(within(tab()).queryByRole('button', { name: 'Open in Jira' })).toBe(null);
  });

  it('AC5: a refused token says to run /desk-setup', async () => {
    const auth = { state: 'auth', text: "Jira didn't accept studia-web's token. Run /desk-setup to add a new one." };
    open(SV, { path, jira: auth });
    expect((await screen.findByRole('alert')).textContent).toBe(auth.text);
    expect(within(tab()).getByRole('button', { name: 'Open in Jira' })).toBeTruthy();
  });
});

describe('Open conversation on the ticket page (DS-1044)', () => {
  const DS563 = { ...DS676, key: 'DS-563', title: 'DS-563 title' };
  const CONV = { conversations: () => null };
  const sheet = () => document.querySelector('[data-start-panel]');

  it('AC6 Open conversation in DS-563\'s header opens the Start sheet on DS-563, beside the page', async () => {
    const { get } = open(DS563, { routes: CONV });
    await screen.findByText(DS563.title);
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    // The panel reads its terminals (DS-749) before it shows the sheet.
    expect(await within(sheet()).findByRole('heading', { name: 'Start a conversation about DS-563' })).toBeTruthy();
    expect(screen.getByText(DS563.title)).toBeTruthy();
    // The sheet sends its request just after it is drawn.
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/sessions/start?repo=bigbenjoman__desk-skills&ticket=DS-563'));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Keep reading' }));
    expect(sheet()).toBeNull();
  });

  it('AC7 o on DS-563\'s ticket page opens the Start sheet on DS-563, and Esc closes it', async () => {
    open(DS563, { routes: CONV });
    await screen.findByText(DS563.title);
    fireEvent.keyDown(window, { key: 'o' });
    expect(await within(sheet()).findByRole('heading', { name: 'Start a conversation about DS-563' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(sheet()).toBeNull();
  });

  it('Open conversation is the primary action while the ticket needs Ben', async () => {
    open({ ...DS563, state: 'needs', question: 'Which payload?' }, { routes: CONV });
    await screen.findByText(DS563.title);
    expect(screen.getByRole('button', { name: 'Open conversation' }).className).toContain('bg-primary');
  });

  it('a GitHub issue ticket, which the start routes do not read, offers neither the button nor o', async () => {
    const issue = { ...DS563, key: 'issue-212', jira_browse: null };
    open(issue, { path: '/t/desk-skills/issue-212', routes: CONV });
    await screen.findByText(issue.title);
    expect(screen.queryByRole('button', { name: 'Open conversation' })).toBeNull();
    fireEvent.keyDown(window, { key: 'o' });
    expect(sheet()).toBeNull();
  });

  it('a slow read of the PR before is never shown under the new PR number', async () => {
    const held = [];
    const get = () => new Promise((done) => held.push((title) => done(json({ pr: { title } }))));
    const tab = (number) => <PrTab t={{ pr: { number } }} get={get} base="/api/x" />;
    const page = render(tab(1));
    page.rerender(tab(2));
    await act(async () => held[0]('The first PR'));
    expect(screen.queryByText('The first PR')).toBeNull();
    await act(async () => held[1]('The second PR'));
    expect(screen.getByText('The second PR')).toBeTruthy();
  });

  it('neither the button nor o opens anything until Conversations exists', async () => {
    open(DS563);
    await screen.findByText(DS563.title);
    expect(screen.queryByRole('button', { name: 'Open conversation' })).toBeNull();
    fireEvent.keyDown(window, { key: 'o' });
    expect(sheet()).toBeNull();
  });
});
