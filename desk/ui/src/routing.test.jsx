// Every owner, repo, ticket and login here is made up. The incident is tests/fixtures/zero-start-incident.json, written
// and read by the pass's own code (pass-decisions.mjs, next-activity.mjs), so what the page says is held to what the
// pass recorded; the other shapes are GET /api/policy's and /api/decisions's (tests/test_desk_ui_models.mjs).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Models } from './models.jsx';
import { CHAIN, incidentPasses } from './pass.fixture.js';
import { client } from './resources.js';
import { ROUTING } from './routing.js';
import { HEAD, OLD_HEAD, OPUS, record as judged, SOL, stage as recommended, stagesBody } from './stages.fixture.js';
import { json } from './test-server.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const F = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/zero-start-incident.json'), 'utf8'));
const NOW = Date.parse(F.at), RESET = F.hold.resetsAt * 1000, MIN = 60_000;

const { record, passes } = incidentPasses(F);
// Each pass the tests need, [what it is given (passRecord), when it is read], as desk's own code writes and reads it: its
// line's tickets and facts, as the snapshot has them. One child does all of them, since those modules need Node.
const CASES = {
  ...passes, due: [record(), RESET + MIN], old: [record(), RESET - 60 * MIN],
  started: [record({ usageHold: null, fallback: null, candidates: [{ key: 'B-9', kind: 'new', verdict: 'started', reason: 'started', vendor: 'claude', login: 'login-a', stage: '0' }] }), NOW],
  // A Go limit whose reset has gone by, which a pass ten minutes after it still couldn't confirm lifted.
  unconfirmed: [record({ at: new Date(RESET + 10 * MIN).toISOString(), candidates: [{ key: 'A-1', kind: 'new', verdict: 'held', reason: 'usage', stage: '0', pool: { vendor: 'go', login: 'plus' } }], fallback: null,
    usageHold: { vendor: 'go', type: 'monthly', resetsAt: F.hold.resetsAt, login: { name: 'plus' }, seen: RESET + 10 * MIN, reading: null } }), RESET + 12 * MIN],
};
CASES.startedLongAgo = [CASES.started[0], NOW + 60 * MIN];
const PASS = JSON.parse(execFileSync('node', ['--input-type=module', '-e', `
  import { mkdtempSync, rmSync } from 'node:fs';
  import { tmpdir } from 'node:os';
  import { join } from 'node:path';
  import { batchPasses, nextActivities } from './desk/bin/next-activity.mjs';
  import { appendPassDecisions, passRecord } from './desk/bin/pass-decisions.mjs';
  const root = mkdtempSync(join(tmpdir(), 'routing-'));
  const read = ([name, [given, now]]) => { const line = passRecord(given), stateDir = join(root, name); appendPassDecisions(stateDir, line); return [name, { next: nextActivities(line, { now }).activities, passes: batchPasses([{ stateDir }]) }]; };
  console.log(JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(process.argv[1])).map(read))));
  rmSync(root, { recursive: true });
`, JSON.stringify(CASES)], { cwd: ROOT, encoding: 'utf8' }));
// A repo's row as the snapshot has it, from one of those passes, or with none.
const repo = (name, pass, ready = 0, of = '') => ({ slug: `acme__${name}`, name, workers: 0, ready, next: (PASS[pass]?.next ?? []).filter((a) => a.key.startsWith(of)), passes: PASS[pass]?.passes ?? [] });
const incident = (pass = 'incident') => [repo('desk', pass, 8, 'A-'), repo('web', pass, 6, 'B-')];
const sub = (name, plan, seven, five, more = {}) => ({ name, email: `${name}@example.com`, label: name, plan, is_default: true, off: false, pinned: [], limit: null,
  reading: { seven_day: { pct: seven, resets_at: RESET }, five_hour: { pct: five, resets_at: RESET }, at: NOW - MIN, none: [] }, ...more });
const snap = (repos, more = {}) => ({ at: F.at, models: { v: 1, rev: 1, scope: 'acme' }, machine: { running: 0 }, fallback_chain: CHAIN,
  subscriptions: { claude: [sub('login-a', 'Ultra', 55, 1)], codex: [sub('pro', null, 6, 2)], repos, waiting: [] }, ...more });

const pick = (route, more = {}) => ({ status: 'recommended', route, reason: 'order', rule: null, ...more });
const DECISION = { id: 'a1', at: '2026-12-22T07:50:00Z', repo: 'acme__web', ticket: 'B-9', status: 'observed',fallback: 'claude/pro@claude-code:high', control: pick('codex/swift@codex:medium'), jev: pick('codex/swift@codex:high', { reason: 'rule', rule: 'hard-builds' }), diverges: { rule: 'hard-builds' } };
const POLICY = { state: 'current', rev: '0123456789abcdef', items: [], next: null };
// With no `stages` the server is one from before them, which refuses the read.
function serve({ policy = POLICY, decisions = { state: 'current', items: [DECISION], next: null }, stages = null } = {}) {
  return vi.fn(async (url) => (url.startsWith('/api/policy') ? json(policy) : url.startsWith('/api/decisions?of=routing') ? (decisions instanceof Response ? decisions : json(decisions))
    : url.startsWith('/api/decisions?of=stages') ? (stages ? json(typeof stages === 'function' ? stages() : stages) : json({ error: { code: 'filter', message: 'of is not one this read takes.' } }, 400)) : json({ error: { code: 'not_found' } }, 404)));
}
async function show(snapshot, answers) {
  const get = serve(answers), go = vi.fn();
  const view = render(<Models path={ROUTING} go={go} get={get} snapshot={snapshot} />);
  await waitFor(() => expect(document.querySelector('[data-policy]').textContent).not.toContain('Reading'));
  return { get, go, ...view };
}
const said = () => document.querySelector('[data-standing]');
const pool = (id) => document.querySelector(`[data-pool="${id}"]`);
const rows = () => Object.fromEntries([...document.querySelectorAll('[data-ticket]')].map((r) => [r.dataset.ticket, [...r.children].map((c) => c.textContent)]));
const stage = (name) => fireEvent.click(within(screen.getByRole('group', { name: 'Stage' })).getByRole('button', { name }));
const task = (name) => [...document.querySelector(`[data-task="${name}"]`).children].map((c) => c.textContent);

beforeEach(() => { window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })); vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { cleanup(); client.clear(); sessionStorage.clear(); vi.useRealTimers(); });

describe('Routing & capacity', () => {
  it('is a tab of Models that reads the shadow router’s record and none of the catalogue, and writes nothing', async () => {
    const { get } = await show(snap(incident()), { stages: stagesBody([]) });
    expect(within(screen.getByRole('navigation', { name: 'Models pages' })).getByRole('link', { current: 'page' }).textContent).toBe('Routing & capacity');
    expect(get.mock.calls).toEqual([['/api/policy?owner=acme'], ['/api/decisions?of=routing&limit=200&owner=acme'], ['/api/decisions?of=stages&limit=50&owner=acme']]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(document.querySelector('[data-feed]').textContent).toMatch(/^Refresh complete\. The shadow router’s record was read on /));
  });

  it('AC1 as the stage chosen changes, each of the incident’s 14 tickets keeps the hold, the passed-over vendors and the next event of the pass', async () => {
    await show(snap(incident()));
    expect(said().textContent).toBe('0 workers · 14 ready · held, next check 27 Dec 2026, 17:00 UTCdesk 8 · web 6. Ready counts alone cannot establish how many can launch.');
    const WAIT = { fix: 'a fix waits for it', handoff: 'a handoff waits for it', resume: 'a resumed session stays on its own subscription', 'later-stage': 'a later stage waits for it', 'open-pr': 'work on an open PR waits for it' };
    const NOT = { fix: 'can’t take a fix', handoff: 'can’t take a handoff', resume: 'can’t take a resumed session', 'later-stage': 'only takes work from its start', 'open-pr': 'can’t take work on an open PR' };
    const all = rows();
    expect(Object.keys(all)).toEqual(F.tickets.map((t) => t.key));
    for (const [key, [at, , wait]] of Object.entries(F.expected)) {
      const [, next, hold, over, event] = all[key];
      expect(next).toBe(at === 'fix' ? 'Fix try' : `Stage ${at}`);
      expect(hold).toContain(`Held Claude is at its separate 7-day overage limit${wait ? `, and ${WAIT[wait]}` : ''}Allowance read 22 Dec 2026, 00:00 UTC`);
      expect(over).toBe(`OpenCode Go: at its own limitCodex: ${wait ? NOT[wait] : 'named, but no sign-in could start it'}`);
      expect(event).toBe('The limit resets27 Dec 2026, 17:00 UTC');
    }
    const by = {};
    for (const name of ['New build', 'Review', 'Resume / fix', 'Commit / handoff']) { stage(name); by[name] = Object.keys(rows()); for (const k of by[name]) expect(rows()[k]).toEqual(all[k]); }
    expect(by).toEqual({ 'New build': ['B-4', 'B-5', 'B-6'], Review: ['A-4', 'A-5', 'A-6', 'A-7', 'A-8'], 'Resume / fix': ['A-1', 'A-2', 'A-3', 'B-1'], 'Commit / handoff': ['B-2', 'B-3'] });
    expect(screen.getByRole('button', { name: 'Commit / handoff' }).getAttribute('aria-pressed')).toBe('true');
    expect(task('Review')).toEqual(['Review', '5 held for Claude', 'Independent Codex or wait', 'Verify pinned seat and exact head']);
  });

  it('DS-1884 a ticket held on another owner’s subscription is at that vendor’s limit, with no window or reset', async () => {
    // As the server sends each of the incident's tickets where login-a is another owner's (subscription-owners.mjs ownNext).
    const hidden = (r) => ({ ...r, passes: r.passes.map((p) => ({ ...p, usage: null })), next: r.next.map((a) => ({ ...a, pool: { vendor: 'claude', login: null }, evidence: { ...a.evidence, at: null }, next: { ...a.next, at: null } })) });
    await show(snap(incident().map(hidden)));
    expect(rows()['A-1'].slice(2)).toEqual(['Held Claude is at its usage limit, and a fix waits for it', rows()['A-1'][3], 'The limit resets']);
    expect(rows()['B-5'][2]).toBe('Held Claude is at its usage limit');
    expect(task('Review')[1]).toBe('5 held for Claude');
  });

  it('the board’s cards: a spent separate allowance reads Exhausted, one with room Eligible', async () => {
    await show(snap(incident()));
    expect(pool('claude login-a').textContent).toContain('Claude UltraExhaustedlogin-a@example.com55% weekly · 1% five-hour. At its separate 7-day overage limit until 27 Dec 2026, 17:00 UTC, though the pass last read that allowance at 93%.');
    // Spent, yet last read with room: its details compare the two and say that is no start.
    expect(pool('claude login-a').textContent).toContain('The pass read93% used');
    expect(within(pool('claude login-a')).getByText('Not a start')).toBeTruthy();
    expect(pool('codex pro').textContent).toContain('CodexEligible');
    // The pass passed it over as full, so room read since then is a dispute, not a start.
    expect(pool('go').textContent).toContain('OpenCode GoHeldplusDisputed: the last pass passed it over, at its own limit, but it now seems to have room.');
    expect(within(pool('go')).getByText('Not a start')).toBeTruthy();
  });

  it('a subscription with no recent reading, out of the order or that desk can’t use is never called Eligible', async () => {
    const stale = sub('login-a', 'Ultra', 5, 1);
    stale.reading.at = NOW - 7 * 60 * MIN;
    const chain = { ...CHAIN, order: ['codex'], vendors: [{ ...CHAIN.vendors[1], usable: false, why: 'Codex is signed out' }], unused: [CHAIN.vendors[0]] };
    await show(snap([repo('desk', 'empty')], { fallback_chain: chain, subscriptions: { claude: [stale], codex: [sub('pro', null, 6, 2)], repos: [repo('desk', 'empty')], waiting: [] } }));
    expect(['claude login-a', 'codex pro', 'go'].map((id) => pool(id).querySelector('[data-verdict]').textContent)).toEqual(['Unread', 'Held', 'Not a fallback']);
    expect(pool('codex pro').textContent).toContain('Codex is signed out.');
  });

  it('with fallback off, or Codex out of the order, no card says a new build may move there', async () => {
    for (const [chain, why] of [[{ ...CHAIN, on: false }, 'Fallback is off'], [{ ...CHAIN, order: ['go'], vendors: [CHAIN.vendors[0]], unused: [CHAIN.vendors[1]] }, 'The fallback order leaves it out']]) {
      await show(snap([repo('desk', 'empty')], { fallback_chain: chain }));
      expect(pool('codex pro').textContent).toBe(`CodexNot a fallbackpro@example.com${why}, so no new build moves to it from Claude. Reviews, and any repo set to code on Codex, still use it.`);
      expect(pool('go').querySelector('[data-verdict]').textContent).toBe(chain.on ? 'Eligible' : 'Not a fallback');
      cleanup(); client.clear();
    }
  });

  it('a limit on Go still shows with fallback off or Go out of the order, for the repos set to code on it', async () => {
    const { usable: _, why: __, ...unused } = CHAIN.vendors[0];
    for (const chain of [{ ...CHAIN, on: false }, { ...CHAIN, order: ['codex'], vendors: [CHAIN.vendors[1]], unused: [unused] }]) {
      await show(snap([repo('desk', 'disputed', 1)], { fallback_chain: chain }));
      expect(pool('go').textContent).toContain('OpenCode GoHeldplusIts 7-day hold until 27 Dec 2026, 17:00 UTC is disputed');
      cleanup(); client.clear();
      await show(snap([repo('desk', 'empty')], { fallback_chain: chain }));
      expect(pool('go').textContent).toContain('OpenCode GoNot a fallback');
      cleanup(); client.clear();
    }
  });

  it('AC2 with no worker, eligible time idle since a reset that has gone by is told from having no ready work', async () => {
    vi.setSystemTime(RESET + 12 * MIN);
    const { rerender, go, get } = await show(snap(incident('missed')));
    expect(said().dataset.standing).toBe('eligible');
    expect(said().textContent).toBe('0 workers · 14 eligible · missed wakeClaude’s limit reset at 27 Dec 2026, 17:00 UTC and no pass has looked since. Eligible time idle: 12 min. The next pass reads the allowance again before anything starts.');
    // None of them is called ready to start, or running.
    expect(Object.values(rows()).every(([, , hold]) => hold.startsWith('Unconfirmed'))).toBe(true);
    rerender(<Models path={ROUTING} go={go} get={get} snapshot={snap([repo('desk', 'empty')])} />);
    expect(said().dataset.standing).toBe('none');
    expect(said().textContent).toContain('0 workers · 0 ready · legitimate idle');
    expect(said().textContent).not.toContain('Eligible time idle');
  });

  it('AC2 a recheck just due is not yet missed, a held queue is not eligible, and ready tickets no pass has seen are', async () => {
    vi.setSystemTime(RESET + MIN);
    await show(snap(incident('due')));
    expect(said().textContent).toContain('0 workers · 14 eligible · recheck due');
    cleanup(); client.clear();
    // The record is days old, yet its limit stands until the reset it names.
    vi.setSystemTime(RESET - 60 * MIN);
    await show(snap(incident('old')));
    expect(said().dataset.standing).toBe('held');
    expect(rows()['A-1'][4]).toBe('The limit resets27 Dec 2026, 17:00 UTC');
    cleanup(); client.clear();
    await show(snap([repo('desk', null, 2)]));
    expect(said().textContent).toContain('0 workers · 2 eligible · not looked at yet');
  });

  it('AC2 a repo no pass has looked at is eligible beside one that is held or due, and each is counted', async () => {
    const both = (pass) => snap([repo('desk', pass, 14), repo('web', null, 3)]);
    await show(both('incident'));
    expect(said().dataset.standing).toBe('eligible');
    expect(said().textContent).toBe('0 workers · 3 eligible · not looked at yetweb 3. No pass has considered these tickets yet, so nothing is known to hold them. 14 more held, next check 27 Dec 2026, 17:00 UTC.');
    cleanup(); client.clear();
    vi.setSystemTime(RESET + 12 * MIN);
    await show(both('missed'));
    expect(said().textContent).toMatch(/^0 workers · 17 eligible · missed wake.*web 3\. No pass has considered these tickets yet/);
  });

  it('AC2 a limit a pass since its reset couldn’t confirm lifted is held, not a missed wake', async () => {
    vi.setSystemTime(RESET + 12 * MIN);
    await show(snap([repo('desk', 'unconfirmed', 1)]));
    expect(said().dataset.standing).toBe('held');
    expect(said().textContent).not.toContain('no pass has looked since');
    expect(rows()['A-1'][2]).toContain('The limit was due to reset, but a pass since then couldn’t confirm it');
  });

  it('AC2 a cloud worker, or one whose pass has gone quiet, is a worker running and not a ticket waiting', async () => {
    await show(snap([{ ...repo('desk', 'empty'), cloud: 1 }]));
    expect(said().textContent).toBe('0 ready · 1 worker runningNo ticket is waiting to start.');
    cleanup(); client.clear();
    vi.setSystemTime(NOW + 60 * MIN);
    const { go } = await show(snap([repo('web', 'startedLongAgo')], { machine: { running: 1 } }));
    expect(said().textContent).toBe('0 ready · 1 worker runningNo ticket is waiting to start.');
    expect(rows()['B-9'].slice(2)).toEqual(['Running On Claude', '–', 'Its worker ends']);
    fireEvent.click(screen.getByRole('link', { name: 'B-9' }));
    expect(go).toHaveBeenLastCalledWith('/workers/web/B-9');
  });

  it('AC3 a disputed allowance stays Held, and its open details say it is not a start', async () => {
    await show(snap([repo('desk', 'disputed', 1)]));
    const go = pool('go');
    expect(go.textContent).toContain('OpenCode GoHeld');
    fireEvent.click(within(go).getByText('Compare readings'));
    expect(go.textContent).toContain('Not a start');
    expect(go.textContent).toContain('The pass read40% used');
    expect(go.textContent).toContain('Room in one reading starts nothing.');
    expect(go.textContent).not.toMatch(/Eligible|Running/);
  });

  it('AC3 each shadow pick says it is not a start, where the work it was for did start', async () => {
    const { go } = await show(snap([repo('web', 'started')], { machine: { running: 1 } }));
    expect(rows()['B-9'].slice(2)).toEqual(['Running On Claude', '–', 'Its worker ends']);
    fireEvent.click(screen.getByRole('link', { name: 'B-9' }));
    expect(go).toHaveBeenLastCalledWith('/workers/web/B-9');
    expect(task('New build')).toEqual(['New build', '1 running on Claude', 'codex/swift@codex:highShadow pick for B-9, not a start', 'Fresh included pool and safe host']);
    fireEvent.click(screen.getByText('Shadow decisions for new builds · 1'));
    const row = document.querySelector('[data-shadow-of="a1"]');
    expect([...row.children].map((c) => c.textContent)).toEqual(['B-922 Dec 2026, 07:50 UTCNot a start', 'claude/pro@claude-code:high', 'Not confirmedNo finished session is recorded for this attempt yet.', 'codex/swift@codex:mediumfirst eligible in the policy’s order', 'codex/swift@codex:highrule hard-builds']);
    expect(within(row).queryByText('Running')).toBeNull();
    expect(document.querySelector('[data-policy]').textContent).toBe('Policy 01234567 · shadow only · paid overflow off');
  });

  const AT = '2026-12-22T07:50:00Z', EARLIER = '2026-12-22T06:50:00Z';
  const records = () => [...document.querySelectorAll('[data-stages] > div > [data-record]')].map((r) => r.querySelector('summary').textContent);
  const stages = async (label) => { fireEvent.click(await screen.findByText(label)); return document.querySelector('[data-stages]'); };

  it('DS-1897 AC1 an opened decision gives what ran and what was recommended a label and evidence each', async () => {
    await show(snap([repo('web', 'started')]), { stages: stagesBody([judged(AT)]) });
    await stages('Shadow decisions by stage · 1 ticket');
    fireEvent.click(screen.getByText(/^B-9 · Stage 4b/));
    const ran = screen.getByRole('region', { name: 'Executed for B-9' }), shadow = screen.getByRole('region', { name: 'Shadow recommendation for B-9' });
    expect(ran.textContent).toBe(`Executed${OPUS}Named by the session itself as it began.Attempta7a7a7a7Began22 Dec 2026, 07:50 UTCEnded22 Dec 2026, 07:50 UTCRepoacme__web`);
    expect(ran.textContent).not.toContain(SOL);
    expect(within(shadow).getByText('Not a start')).toBeTruthy();
    expect(shadow.querySelector('[data-activity="review"]').textContent).toBe(`Review${SOL}1 route ruled out for Review${OPUS}: its maker wrote some of the work`);
    expect(shadow.querySelector('[data-activity="refutation"]').textContent).toContain('Check of the reviewHoldWorth another look once a person reviews it.2 routes ruled out');
    expect(shadow.textContent).toContain('Judged atcommit c0ffee12Facts read22 Dec 2026, 07:50 UTC, after the passPolicy01234567');
    // The board's row for the stage names it too, as a pick and never a start.
    expect(task('Review').slice(1, 3)).toEqual(['None', `${SOL}Shadow pick for B-9, not a start`]);
  });

  it('DS-1897 AC1 a route the session never named, or work that never started, is never shown as one that ran', async () => {
    const rows = [judged(AT, { id: 'held', ticket: 'B-1', attempt: null, ran: null, real: { verdict: 'held', reason: 'usage', vendor: null } }), judged(AT, { id: 'quiet', ticket: 'B-2', ran: { route: null, asked: SOL, started_at: AT, ended_at: AT } }),
      judged(AT, { id: 'live', ticket: 'B-3', ran: null, configured: OPUS }), judged(AT, { id: 'resumed', ticket: 'B-4', attempt: null, ran: null })];
    await show(snap([repo('desk', 'empty')]), { stages: stagesBody(rows) });
    await stages('Shadow decisions by stage · 4 tickets');
    const said = (key) => screen.getByRole('region', { name: `Executed for ${key}`, hidden: true }).textContent;
    expect(said('B-1')).toContain('Nothing startedA usage limit held it.');
    expect(said('B-2')).toContain(`Not confirmedStarted on Claude. The session never named the model it ran. It was set to ${SOL}.`);
    expect(said('B-3')).toContain(`Not confirmedStarted on Claude. No finished session is recorded for this attempt yet. It was set to ${OPUS}.`);
    expect(said('B-4')).toContain('Not confirmedStarted on Claude. The pass recorded no attempt to match it to.');
  });

  it('DS-1897 AC2 a refresh that brings a late decision on an old commit lists it as earlier, under the current one', async () => {
    const current = judged(AT);
    let items = [current];
    await show(snap([repo('desk', 'empty')]), { stages: () => stagesBody(items) });
    await stages('Shadow decisions by stage · 1 ticket');
    expect(records()).toEqual(['B-9 · Stage 4b · latest, pass of 22 Dec 2026, 07:50 UTC · commit c0ffee12']);
    // Recorded after the current one, for the pass before it.
    items = [current, judged(EARLIER, { id: 'r0', at: '2026-12-22T07:58:00Z', head: OLD_HEAD, latest: false, decisions: [recommended('review', OPUS)] })];
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Earlier decisions · 1')).toBeTruthy();
    expect(records()).toEqual(['B-9 · Stage 4b · latest, pass of 22 Dec 2026, 07:50 UTC · commit c0ffee12']);
    expect(document.querySelector('[data-earlier] [data-record] summary').textContent).toBe('B-9 · Stage 4b · earlier, pass of 22 Dec 2026, 06:50 UTC · commit 0ddba115');
    expect(task('Review')[2]).toBe(`${SOL}Shadow pick for B-9, not a start`);
  });

  it('DS-1897 AC3 with the shadow router off, what it recorded is still readable and says it is not new', async () => {
    const off = { observer: 'off', asOf: AT };
    await show(snap([repo('desk', 'empty')]), { stages: stagesBody([judged(AT)], off), decisions: { state: 'current', items: [DECISION], next: null, ...off } });
    const list = await stages('Shadow decisions by stage · 1 ticket');
    expect(list.querySelector('[data-stopped]').textContent).toBe('The shadow router is off, so it is recording nothing new. What is here was recorded before, the last on 22 Dec 2026, 07:50 UTC.');
    fireEvent.click(screen.getByText(/^B-9 · Stage 4b/));
    expect(screen.getByRole('region', { name: 'Shadow recommendation for B-9' }).textContent).toContain(SOL);
    expect(document.querySelector('[data-policy]').textContent).toBe('Policy 01234567 · shadow router off · paid overflow off');
    expect(task('Review')[2]).toBe(`${SOL}Shadow pick for B-9, recorded 22 Dec 2026, 07:50 UTC, not a start`);
    expect(document.querySelector('[data-shadow] [data-stopped]')).toBeTruthy();
  });

  it('DS-1897 with the shadow router off and nothing recorded, it says both', async () => {
    await show(snap([repo('desk', 'empty')]), { stages: stagesBody([], { observer: 'off' }) });
    expect((await stages('Shadow decisions by stage · none')).textContent).toContain('The shadow router is off, so it is recording nothing new.None recorded yet.');
  });

  it('DS-2082 AC5 a router that is on and has recorded nothing for a day says so in the open, with its last error or that there was none', async () => {
    const silent = [{ repo: 'acme__web', since: AT, error: 'the observer store cannot be made: EACCES', error_at: AT }, { repo: 'acme__app', since: AT, error: null, error_at: null }];
    await show(snap([repo('desk', 'empty')]), { stages: stagesBody([], { silent }) });
    await waitFor(() => expect(document.querySelectorAll('[data-silent]')).toHaveLength(2));
    expect([...document.querySelectorAll('[data-silent]')].map((p) => [p.textContent, p.closest('details')])).toEqual([
      ['The shadow router has recorded nothing for acme__web since 22 Dec 2026, 07:50 UTC, though workers have started. Last error, 22 Dec 2026, 07:50 UTC: the observer store cannot be made: EACCES', null],
      ['The shadow router has recorded nothing for acme__app since 22 Dec 2026, 07:50 UTC, though workers have started. No error was recorded.', null]]);
  });

  it('DS-1897 a software stage and a hold say so, more than ten tickets wait to be asked for, and no control changes the router', async () => {
    const many = Array.from({ length: 12 }, (_, i) => judged(AT, { id: `r${i}`, ticket: `B-${i}`, stage: '7', decisions: [recommended('release', 'software'), recommended('recovery', 'software', { escalation: OPUS })] }));
    await show(snap([repo('desk', 'empty')]), { stages: stagesBody(many, { total: 60 }) });
    const list = await stages('Shadow decisions by stage · 12 tickets');
    expect(list.textContent).toContain('The newest 12 of 60 are here.');
    expect(records()).toHaveLength(10);
    expect(within(list).getAllByRole('button', { hidden: true }).map((b) => b.textContent)).toEqual(['Show all 12 tickets']);
    fireEvent.click(within(list).getByText('Show all 12 tickets'));
    expect(records()).toHaveLength(12);
    expect(list.querySelector('[data-activity="recovery"]').textContent).toBe(`RecoveryDesk’s own software, then ${OPUS} if it needs a model`);
    expect(task('Commit / handoff')[2]).toBe('Desk’s own softwareShadow pick for B-0, not a start');
  });

  it('DS-1897 a refused read by stage gives the server’s reason, guesses no decision, and leaves held work held', async () => {
    await show(snap(incident()));
    const list = await stages('Shadow decisions by stage · none');
    await waitFor(() => expect(list.textContent).toContain('of is not one this read takes.'));
    expect(records()).toEqual([]);
    expect(task('Review')[2]).toBe('Independent Codex or wait');
    expect(said().dataset.standing).toBe('held');
    expect(Object.values(rows()).every(([, , hold]) => hold.startsWith('Held'))).toBe(true);
    // A refresh that is refused it again never says it is complete.
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(document.querySelector('[data-feed]').textContent).toMatch(/^Refresh failed on /));
  });

  it('DS-2083 AC9 a live trial shows its finished pairs, those it needs and what it has spent, in one line', async () => {
    const line = () => document.querySelector('[data-trial]')?.textContent ?? null;
    const trial = { state: 'running', finished: 2, needed: 5, spent_usd: 6.4, limit_usd: 40 };
    await show(snap([repo('desk', 'empty')]), { policy: { ...POLICY, trial } });
    expect(line()).toBe('Router trial running · 2 of 5 pairs finished · $6.40 spent of $40.00');
    cleanup(); client.clear();
    await show(snap([repo('desk', 'empty')]), { policy: { ...POLICY, trial: { ...trial, state: 'stopped', finished: 0, needed: 1, spent_usd: 0, limit_usd: null } } });
    expect(line()).toBe('Router trial stopped · 0 of 1 pair finished · $0.00 spent');
    for (const none of [{ ...POLICY, trial: null }, POLICY]) {
      cleanup(); client.clear();
      await show(snap([repo('desk', 'empty')]), { policy: none });
      expect(line()).toBeNull();
    }
  });

  it('with no policy and no record it says so, and the holds still show', async () => {
    await show(snap(incident()), { policy: { state: 'absent', rev: null, items: [], next: null }, decisions: json({ error: { code: 'x', message: 'The log is locked.' } }, 500) });
    expect(document.querySelector('[data-policy]').textContent).toBe('No shadow policy set · paid overflow off');
    expect(await screen.findByText(/The log is locked/)).toBeTruthy();
    expect(task('New build')[2]).toBe('Codex if eligible');
    expect(Object.keys(rows())).toHaveLength(14);
  });

  it('rolled back to a server without what this adds, every ticket and its subscription still read held', async () => {
    const older = incident().map(({ passes: _, ...r }) => ({ ...r, next: r.next.map(({ alternatives: __, ...a }) => a) }));
    await show(snap(older));
    expect(said().dataset.standing).toBe('held');
    expect(pool('claude login-a').textContent).toContain('Claude UltraExhausted');
    expect(Object.values(rows()).every(([, , hold, over]) => hold.startsWith('Held') && over === 'None recorded')).toBe(true);
  });

  it('subscriptions that cannot be read say so, and no hold is guessed', async () => {
    render(<Models path={ROUTING} go={vi.fn()} get={serve()} snapshot={snap([], { subscriptions: { error: 'EISDIR' } })} />);
    expect(screen.getByRole('heading', { name: 'Desk can’t read this Mac’s subscriptions' })).toBeTruthy();
    expect(said()).toBeNull();
  });

  it('links to the screens that hold the evidence, each control named and in reading order', async () => {
    const { go } = await show(snap(incident()));
    const links = within(screen.getByRole('navigation', { name: 'Related screens' })).getAllByRole('link');
    for (const a of links) fireEvent.click(a);
    expect(go.mock.calls.map(([to]) => to)).toEqual(['/workers', '/health', '/decisions', '/levers', '/repos', '/usage']);
    expect(within(screen.getByRole('group', { name: 'Stage' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['All stages', 'New build', 'Review', 'Resume / fix', 'Commit / handoff']);
    expect(['Task decisions', 'Waiting tickets'].map((name) => screen.getByRole('region', { name }).tabIndex)).toEqual([0, 0]);
  });
});
