// suite: pass phase: lock requests (the resumable lock requests whose ticket has ended)
// layer: L1
import { decideLockRequests, endedWhy, lockFree, LOCK_PARK_KIND, whenOff } from '../desk/bin/pass/lock-requests.mjs';
let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const req = (ticket, o = {}) => ({ want: `W-${ticket}`, pool: 'slot:heavy', repo: 'acme__web', ticket, arrived: '2026-12-01T10:00:00Z', away: '2026-12-01T10:05:00Z', offered: null, passed: null, misses: 0, ...o });
const tickets = new Map(Object.entries({
  'DS-1': { key: 'DS-1', state: 'done' },
  'DS-2': { key: 'DS-2', state: 'parked', park: { clears_when: { kind: 'pr-merged' } } },
  'DS-3': { key: 'DS-3', state: 'parked', park: { clears_when: { kind: LOCK_PARK_KIND } } },
  'DS-4': { key: 'DS-4', state: 'running' },
  'DS-5': { key: 'DS-5', state: 'failed' },
  'DS-6': { key: 'DS-6', state: 'pending' },
}));
const snap = (o = {}) => ({ requests: ['DS-1', 'DS-2', 'DS-3', 'DS-4', 'DS-5', 'DS-6', 'DS-9'].map((k) => req(k)), tickets, repo: 'acme__web', dry: false, ...o });
const drops = (actions) => actions.find((a) => a.type === 'drop-requests')?.drops.map((d) => d.ticket) ?? [];

t('DS-1178 AC4 a request whose ticket is done, failed, dropped from every batch or parked on something else is dropped', drops(decideLockRequests(snap())), ['DS-1', 'DS-2', 'DS-5', 'DS-9']);
t('DS-1178 AC4 one parked on the lock, running or pending is kept', ['DS-3', 'DS-4', 'DS-6'].map((k) => endedWhy(k, tickets.get(k))), [null, null, null]);
t('DS-1178 one whose ticket now runs in a cloud session (pushed-cloud) is dropped, as no local resume comes',
  endedWhy('DS-7', { state: 'running', location: 'cloud' }), 'DS-7 runs in a cloud session');
t('DS-1178 a local try on a cloud-opened PR keeps location=cloud but resumes here, so it is kept',
  endedWhy('DS-8', { state: 'running', location: 'cloud', cloud: { pr_at: '2026-12-01T10:00:00Z' }, result: { pr: 7 } }), null);
t('DS-1178 each drop says why, and the report names it', decideLockRequests(snap()).filter((a) => a.type === 'out').map((a) => a.line).slice(0, 2),
  ['DS-1 lock request: DS-1 is done, so its lock request is dropped', 'DS-2 lock request: DS-2 is parked on something other than the lock, so its lock request is dropped']);
t('DS-1178 the queue is moved on after the drops while a request waits away', decideLockRequests(snap()).at(-1), { type: 'advance-requests' });
t('DS-1178 another repo\'s request, or one whose run is live, is not this pass\'s to drop',
  drops(decideLockRequests(snap({ requests: [req('DS-1', { repo: 'other__repo' }), req('DS-5', { away: null })] }))), []);
t('DS-1178 a batch that does not read drops nothing, but the queue still moves on', decideLockRequests(snap({ tickets: null })), [{ type: 'advance-requests' }]);
t('DS-1178 an unread store, or none waiting, does nothing', [decideLockRequests(snap({ requests: null })), decideLockRequests(snap({ requests: [] }))], [[], []]);
const dry = decideLockRequests(snap({ dry: true }));
t('DS-1178 a dry run drops nothing and moves nothing, and says what it would drop', [dry.map((a) => a.type).every((x) => x === 'out'), dry[0].line], [true, 'DS-1 lock request: DS-1 is done, so its lock request is dropped (dry run: would drop)']);
t('DS-1149 once lock-exit-resume no longer acts, every away request of this repo is dropped, so a resume already requeued queues afresh',
  whenOff([req('DS-3'), req('DS-6', { offered: '2026-12-01T10:10:00Z' }), req('DS-4', { away: null }), req('DS-7', { repo: 'other__repo' })], 'acme__web').map((d) => [d.repo, d.ticket]), [['acme__web', 'DS-3'], ['acme__web', 'DS-6']]);

// DS-1700 AC2: a slot offered before the pass began, to this batch's ticket the pass did not resume, is handed on.
{
  const began = Date.parse('2026-12-01T10:15:00Z');
  const OFFERED = { offered: '2026-12-01T10:10:00Z' };
  const mine = new Set(['DS-3', 'DS-4', 'DS-6']);
  const declines = (o) => decideLockRequests(snap({ own: mine, began, ...o })).find((a) => a.type === 'decline-offers')?.declines ?? [];
  t('DS-1700 AC2 an offer to a ticket still parked or pending after the pass is handed on, naming why',
    declines({ requests: [req('DS-3', OFFERED), req('DS-6', OFFERED)] }).map((d) => [d.ticket, d.offered, d.why]),
    [['DS-3', '2026-12-01T10:10:00Z', 'DS-3 is parked and this pass did not resume it, so the slot offered at 2026-12-01T10:10:00Z goes to the next request'],
      ['DS-6', '2026-12-01T10:10:00Z', 'DS-6 is pending and this pass did not resume it, so the slot offered at 2026-12-01T10:10:00Z goes to the next request']]);
  t('DS-1700 AC1 an offer to a ticket the pass resumed (now running) is kept for its resume', declines({ requests: [req('DS-4', OFFERED)] }), []);
  t('DS-1700 an offer made after the pass began is left for the pass it woke', declines({ requests: [req('DS-3', { offered: '2026-12-01T10:16:00Z' })] }), []);
  t('DS-1700 another batch\'s ticket, another repo\'s request, or one not offered is not this pass\'s to hand on',
    declines({ own: new Set(['DS-4']), requests: [req('DS-3', OFFERED), req('DS-6', { ...OFFERED, repo: 'other__repo' }), req('DS-6')] }), []);
  t('DS-1700 an ended ticket\'s request is dropped, not handed on', [declines({ requests: [req('DS-1', OFFERED)] }), drops(decideLockRequests(snap({ own: mine, began, requests: [req('DS-1', OFFERED)] })))], [[], ['DS-1']]);
  const dryRun = decideLockRequests(snap({ own: mine, began, dry: true, requests: [req('DS-3', OFFERED)] }));
  t('DS-1700 a dry run hands nothing on and says what it would', [dryRun.map((a) => a.type), /would hand on\)$/.test(dryRun[0].line)], [['out'], true]);
}

// A triaged ticket whose worker already printed AUTOPILOT_DONE is never respawned, so its request goes.
{
  const fin = new Map(Object.entries({
    'DS-10': { key: 'DS-10', state: 'triaged' }, 'DS-11': { key: 'DS-11', state: 'triaged' }, 'DS-12': { key: 'DS-12', state: 'triaged' },
  }));
  const s = (finished) => ({ requests: ['DS-10', 'DS-11', 'DS-12'].map((k) => req(k)), tickets: fin, finished, repo: 'acme__web', dry: false });
  const got = decideLockRequests(s(new Map([['DS-10', true], ['DS-11', false], ['DS-12', null]])));
  t('DS-1701 AC1 a triaged ticket whose worker printed AUTOPILOT_DONE has its away request dropped, and the line names it',
    [drops(got), got.filter((a) => a.type === 'out').map((a) => a.line)],
    [['DS-10'], ["DS-10 lock request: DS-10's worker already finished (it printed AUTOPILOT_DONE), so its lock request is dropped"]]);
  t('DS-1701 AC2 one whose worker has not finished is kept', endedWhy('DS-11', fin.get('DS-11'), false), null);
  t('DS-1701 AC3 one whose finished marker could not be read is kept, and with none read at all nothing is dropped',
    [endedWhy('DS-12', fin.get('DS-12'), null), drops(decideLockRequests(s(null)))], [null, []]);
  t('DS-1701 a running or lock-parked ticket is not judged by an earlier run\'s marker',
    [endedWhy('DS-4', tickets.get('DS-4'), true), endedWhy('DS-3', tickets.get('DS-3'), true)], [null, null]);
}

// DS-1149: a `lock <class> free` park holds once the ticket's request is offered its slot, idle or gone.
const at = { repo: 'acme__web', ticket: 'DS-3', pool: 'test' };
const holds = (rows, o = at) => lockFree(rows, o).holds;
t('DS-1149 AC2 the park clears once a slot is offered to its request', holds([req('DS-3', { offered: '2026-12-01T10:10:00Z' })]), true);
t('DS-1149 only a request offered a slot says so, which is what starts its resume past a full lock queue',
  [{ offered: '2026-12-01T10:10:00Z' }, { idle: '2026-12-01T10:20:00Z' }, { passed: '2026-12-01T10:12:00Z' }].map((o) => lockFree([req('DS-3', o)], at).offered === true).concat(lockFree([], at).offered === true), [true, false, false, false]);
t('DS-1149 an idle request (missed its handoffs) clears the park, so its resume asks again', holds([req('DS-3', { idle: '2026-12-01T10:20:00Z' })]), true);
t('DS-1149 a request no longer in the queue clears the park', holds([req('DS-4')]), true);
t('DS-1149 a request still waiting away does not clear it', holds([req('DS-3')]), false);
t('DS-1149 a passed request (it missed its handoff, and a quiet pool never offers it again) clears it, so its resume asks again',
  holds([req('DS-3', { passed: '2026-12-01T10:12:00Z' })]), true);
t('DS-1149 a request a live run holds does not clear it', holds([req('DS-3', { away: null })]), false);
t('DS-1149 another repo\'s request for the ticket is not its own', holds([req('DS-3', { repo: 'other__repo' })]), true);
t('DS-1149 tsc and lint read the heavy pool, light the light pool',
  [holds([req('DS-3')], { ...at, pool: 'tsc' }), holds([req('DS-3')], { ...at, pool: 'lint' }), holds([req('DS-3')], { ...at, pool: 'light' }),
    holds([req('DS-3', { pool: 'slot:light' })], { ...at, pool: 'light' })], [false, false, true, false]);
let threw = null;
try { lockFree(null, at); } catch (e) { threw = e.message; }
t('DS-1149 an unread store throws, so the check fails rather than clears', threw, 'the lease store could not be read');

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
