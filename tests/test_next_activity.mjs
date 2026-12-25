// suite: next activity (what each ticket a pass considered does next, as the pass and Usage both read it)
// layer: L1
// covers: desk/bin/next-activity.mjs desk/bin/pass-decisions.mjs desk/bin/pass/limit-chain.mjs desk/bin/pass/limit-chain-run.mjs
// The zero-start incident of fixtures/zero-start-incident.json replayed through the pass's own order and
// decision log, then the line it writes read as Usage reads it. Fixed clock, scratch folders, no process.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_MS, PASS_GRACE_MS } from '../desk/bin/borrow.mjs';
import { nextCheck } from '../desk/bin/capacity-check.mjs';
import { batchActivities, batchPasses, nextActivities } from '../desk/bin/next-activity.mjs';
import { decisionLog, decisionsPath } from '../desk/bin/pass-decisions.mjs';
import { toHandoff, toResume } from '../desk/bin/pass/eligibility.mjs';
import { chainFacts, chainTakes, recordedWait } from '../desk/bin/pass/limit-chain-run.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const F = JSON.parse(readFileSync(new URL('./fixtures/zero-start-incident.json', import.meta.url), 'utf8'));
const root = scratch('next-activity-');
const NOW = Date.parse(F.at), HOUR = 3_600_000, RESET = new Date(F.hold.resetsAt * 1000).toISOString();
const worktrees = join(root, 'wt');
for (const x of F.tickets) if (x.kept) mkdirSync(join(worktrees, x.key), { recursive: true });
const hold = (more = {}) => ({ ...F.hold, reading: { ...F.hold.reading, at: Date.parse(F.hold.reading.at) }, seen: NOW, ...more });

// One pass over the fixture's tickets that starts nothing, as pass.mjs runs it: with a vendor named, the loop
// is given only what the order takes and its pick gives no login; with none, `loopStop` stops the loop
// before its first ticket. -> the state folder and the line written there.
let n = 0;
function pass({ tickets = F.tickets, chain = F.chain, record = F.record, usageHold = hold(), at = F.at, everyMs = F.every_ms, ...more } = {}) {
  const state = join(root, `state-${++n}`);
  const takes = (x) => chainTakes(chain, x, chainFacts(x, worktrees));
  const spawnable = chain ? tickets.filter(takes) : tickets;
  const login = F.hold.login;
  const log = decisionLog({ resume: toResume, handoff: toHandoff, started: () => false, spawned: () => 0, holds: () => ({}), rooms: () => ({ machine: 2, repo: 2, memory: 4, load: Infinity }),
    loginName: () => login.name, repoSub: { source: 'default', login }, repoLogin: login, stageWait: (x) => recordedWait(x, { chain, worktrees }) });
  if (chain) for (const x of spawnable) log.verdict(x, { type: 'skip', why: 'no login could start a new session' });
  const said = log.write(state, { at, repo: 'acme__w', batch: null, eligible: tickets, heldBack: [], spawnable, outside: chain ? 'usage' : null, tickets, usageHold, fallback: record, everyMs, ...more });
  if (said.length) throw new Error(said[0]);
  return { state, takes, line: JSON.parse(readFileSync(decisionsPath(state), 'utf8').trim()) };
}
const of = (view, key) => view.activities.find((a) => a.key === key);

// ---- AC1: the incident's fourteen ready records
{
  const { state, takes, line } = pass();
  const view = nextActivities(line, { now: NOW });
  t('AC1 fourteen records considered, none started', [view.activities.length, line.candidates.some((r) => r.verdict === 'started')], [14, false]);
  t('AC1 each has its stage, what holds it, and what of its stage keeps it off the order', Object.fromEntries(view.activities.map((a) => [a.key, [a.stage, a.state, a.stage_wait ?? null]])), F.expected);
  t('AC1 a ticket reads held by its stage exactly where the pass\'s own order refused it', view.activities.map((a) => a.state === 'stage'), F.tickets.map((x) => !takes(x)));
  t('AC1 each gives the reason the pass recorded for it', view.activities.map((a) => a.reason), line.candidates.map((r) => r.reason));
  t('AC1 each names the pool the limit is on, with that limit and its reset', new Set(view.activities.map((a) => j(a.pool))).size === 1 && view.activities[0].pool,
    { vendor: 'claude', login: 'login-a', window: 'seven_day', limit: 'seven_day_overage_included', resets_at: RESET });
  t('AC1 and the age of the reading it stood on, 7h56m30s', view.activities.every((a) => j(a.evidence) === j({ from: 'usage-reading', at: F.hold.reading.at, age_s: 28_590 })), true);
  t('AC1 Usage reads the pass\'s line to the same answer', batchActivities([{ stateDir: state, batch: 'B', q: { tickets: Object.fromEntries(F.tickets.map((x) => [x.key, x])) } }], NOW),
    view.activities.map((a) => ({ batch: 'B', ...a })));
  t('AC1 no email reaches the line', j(line).includes('@'), false);
  t('DS-1889 AC1 each names the vendor the order chose and what kept it off that vendor', Object.fromEntries(view.activities.map((a) => [a.key, a.alternatives])),
    Object.fromEntries(F.tickets.map((x) => [x.key, [{ vendor: 'codex', reason: F.expected[x.key][2] ?? 'no-login' }]])));
  const { reading_age_s: age, ...usage } = line.usage;
  t('DS-1889 the pass gives its limit without the age of its reading, and its counts', [age, batchPasses([{ stateDir: state, batch: 'B' }, { stateDir: join(root, 'none') }, {}])],
    [28_590, [{ batch: 'B', at: F.at, next_pass_at: new Date(NOW + F.every_ms).toISOString(), usage, counts: line.counts }]]);
}
{
  const over = (line) => nextActivities(line, { now: NOW }).activities.map((a) => a.alternatives);
  const skipped = [{ vendor: 'go', reason: 'limited' }, { vendor: 'codex', reason: 'stale_reading' }];
  t('DS-1889 AC1 with every vendor passed over, each ticket has each one\'s own reason', over(pass({ chain: null, record: { decision: 'hold', skipped }, loopStop: 'usage' }).line), F.tickets.map(() => skipped));
  t('DS-1889 with the order not consulted there is none', over(pass({ chain: null, record: null, loopStop: 'usage' }).line), F.tickets.map(() => []));
  t('DS-1889 nor for a ticket no limit holds, or one that started', over({ at: F.at, fallback: { decision: 'codex', skipped }, candidates: [{ key: 'D-1', kind: 'new', verdict: 'held', reason: 'collision' }, { key: 'D-2', kind: 'new', verdict: 'started', reason: 'started', vendor: 'codex' }] }), [[], []]);
}

// ---- AC2: evidence that no longer says leaves eligibility unknown, and no other subscription is named
{
  const { line } = pass();
  const states = (l, now) => [...new Set(nextActivities(l, { now }).activities.map((a) => `${a.state}/${a.why ?? ''}/${a.route}`))];
  // The same line under a pass time close to the reading, so only the evidence under test is old.
  const at = (when, more = {}) => ({ ...line, at: new Date(when).toISOString(), ...more });
  const reset = Date.parse(RESET);
  t('AC2 a second before the reset the hold stands', states(at(reset - 60_000), reset - 1000), ['stage//null', 'pool//null']);
  t('AC2 at the reset, with no newer pass, every ticket is unknown, never ready', states(at(reset - 60_000), reset), ['unknown/reading-expired/null']);
  const noReset = (age) => at(NOW, { usage: { ...line.usage, resets_at: null, reading_age_s: age } });
  t('AC2 a hold with no known reset stands on a recent reading', states(noReset(60), NOW), ['stage//null', 'pool//null']);
  t('AC2 and is unknown on one over six hours old', states(noReset(6 * 3600 + 1), NOW), ['unknown/reading-expired/null']);
  t('AC2 or on none', states(noReset(null), NOW), ['unknown/reading-missing/null']);
  t('AC2 a hold naming no window is an ambiguous plan', states({ ...line, usage: { ...line.usage, window: null } }, NOW), ['unknown/plan-ambiguous/null']);
  t('AC2 so is one naming no login, for every ticket', states(pass({ usageHold: hold({ login: null }) }).line, NOW), ['unknown/plan-ambiguous/null']);
  t('AC2 a pass older than a batch reads live says nothing now', [states(line, NOW + LIVE_MS - 1000), states(line, NOW + LIVE_MS)], [['stage//null', 'pool//null'], ['unknown/record-stale/null']]);
  const slow = pass({ everyMs: HOUR / 2 }).line, late = NOW + HOUR / 2 + PASS_GRACE_MS;
  t('AC2 one whose next pass is due later than that stands until that pass is overdue', [states(slow, late - 1000), states(slow, late)], [['stage//null', 'pool//null'], ['unknown/record-stale/null']]);
  t('AC2 an unknown one is looked at again at the next pass, not at the reset gone by', of(nextActivities(at(reset - 60_000), { now: reset }), 'A-1').next, { event: 'next-pass', at: null });
  // What the order named is never shown as somewhere a waiting ticket can go.
  t('AC2 no ticket that did not start names Codex, though the order did', [line.fallback.decision, nextActivities(line, { now: NOW }).activities.some((a) => a.route || a.pool.vendor !== 'claude')], ['codex', false]);
}

// ---- AC3: no route at all
{
  const full = { decision: 'hold', skipped: [{ vendor: 'go', reason: 'limited' }, { vendor: 'codex', reason: 'limited' }] };
  const { line } = pass({ chain: null, record: full, loopStop: 'usage' });
  t('AC3 every vendor full: the pass records usage as what bound it, and Claude\'s own reset as its next check', [line.binding, line.next_check], ['usage', { event: 'usage-reset', at: RESET }]);
  t('AC3 and each ticket is held by its pool until then, none by its stage', [...new Set(nextActivities(line, { now: NOW }).activities.map((a) => `${a.state} ${a.next.at}`))], [`pool ${RESET}`]);
  t('AC3 the incident\'s own pass names the limit and Claude\'s reset', [pass().line.binding, pass().line.next_check], ['usage', { event: 'usage-reset', at: RESET }]);

  const one = [{ key: 'C-1', state: 'triaged' }];
  const nextPass = new Date(NOW + F.every_ms).toISOString();
  const other = (r, more = {}) => pass({ tickets: one, chain: null, record: null, usageHold: null, loopStop: r, ...more }).line;
  t('AC3 a hold with no reset is looked at again at the supervisor\'s next pass', [other('base').binding, other('base').next_check], ['base', { event: 'base-green', at: nextPass }]);
  t('AC3 and at no known time where a session runs the passes', [other('base', { everyMs: null }).next_check, 'next_pass_at' in other('base', { everyMs: null })], [{ event: 'base-green', at: null }, false]);
  t('AC3 a hold no code matches is unknown', nextActivities(other(null, { held: 'something new holds it' }), { now: NOW }).activities.map((a) => [a.state, a.why]), [['unknown', 'hold-unmatched']]);
}

// ---- a Codex login held after slow starts, met at the pick (no login) and at the preflight (usage_limit)
{
  const state = join(root, 'slow'), tickets = ['E-1', 'E-2'].map((key) => ({ key, state: 'triaged' }));
  const read = (repoSub, slowStart) => {
    const log = decisionLog({ resume: () => false, handoff: () => false, started: () => false, spawned: () => 0, holds: () => ({}), rooms: () => ({ machine: 2, repo: 2, memory: 4, load: Infinity }), repoSub });
    log.verdict(tickets[0], { type: 'skip', why: 'no login could start a new session' });
    log.launched(tickets[1], 'usage_limit');
    log.write(state, { at: F.at, repo: 'acme__w', batch: null, eligible: tickets, heldBack: [], spawnable: tickets, tickets, slowStart, everyMs: F.every_ms });
    const line = JSON.parse(readFileSync(decisionsPath(state), 'utf8').trim().split('\n').at(-1));
    return [line.binding, ...nextActivities(line, { now: NOW }).activities.map((a) => `${a.reason} ${a.state} ${a.next.event}`)];
  };
  t('a start a slow-start hold stopped waits for the hold to end, whichever step met it', read({ codex: { name: 'pro' } }, true), ['login-hold', 'login-hold waiting hold-ends', 'login-hold waiting hold-ends']);
  t('without that hold, or on another vendor, each keeps its own reason', [read({ codex: { name: 'pro' } }, false), read({ go: { name: 'plus' } }, true)].map((r) => r[0]), ['no-login', 'no-login']);
  // DS-1868: the same pass met a limit on another subscription, which alone sets the batch's next check.
  const log = decisionLog({ resume: () => false, handoff: () => false, started: () => false, spawned: () => 0, holds: () => ({}), rooms: () => ({ machine: 2, repo: 2, memory: 4, load: Infinity }), repoSub: { codex: { name: 'pro' } } });
  log.verdict(tickets[0], { type: 'skip', why: 'no login could start a new session' });
  log.decided(tickets[1], { verdict: 'held', reason: 'usage', pool: { login: 'plus', vendor: 'go' } });
  log.write(state, { at: F.at, repo: 'acme__w', batch: null, eligible: tickets, heldBack: [], spawnable: tickets, tickets, slowStart: true, limits: [hold({ vendor: 'go', login: { name: 'plus' } })], everyMs: F.every_ms });
  const line = JSON.parse(readFileSync(decisionsPath(state), 'utf8').trim().split('\n').at(-1));
  const check = nextCheck(null, line, { now: NOW, random: () => 0 });
  t('DS-1868 a slow-start hold beside a Go limit keeps its own reason, and the next check is Go\'s', [line.candidates.map((r) => r.reason), check?.pool.vendor, check?.resets_at], [['login-hold', 'usage'], 'go', RESET]);
}

// ---- the other pools and states
{
  const row = (r) => ({ key: 'D-1', kind: 'new', verdict: 'held', stage: '0', ...r });
  const read = (r, more = {}) => nextActivities({ at: F.at, candidates: [row(r)], ...more }, { now: NOW }).activities[0];
  const goUsage = { login: 'plus', vendor: 'go', window: 'monthly', pct: 100, resets_at: RESET, reading_age_s: 5 };
  t('a start with no login waits for the limit on its own pool', read({ reason: 'no-login', pool: { login: 'plus', vendor: 'go' } }, { usage: goUsage }).state, 'pool');
  t('one on another pool waits for a person, whatever limit the pass met', (({ state, next }) => [state, next.event])(read({ reason: 'no-login', pool: { login: 'login-a', vendor: 'claude' } }, { usage: goUsage })), ['waiting', 'person-acts']);
  t('a resume on another subscription keeps its own pool, and waits for the limit that holds every start', (({ state, pool, stage_wait: wait, next }) => [state, pool, wait ?? null, next])(read({ kind: 'resume', reason: 'usage', stage_wait: 'resume', pool: { login: 'login-b', vendor: 'claude' } }, { usage: goUsage })),
    ['waiting', { login: 'login-b', vendor: 'claude' }, null, { event: 'usage-reset', at: RESET }]);
  t('a usage hold the line does not name is unknown', (({ state, why }) => [state, why])(read({ reason: 'usage' })), ['unknown', 'reading-missing']);
  t('a started one is running on the subscription it started on', (({ state, route, pool }) => [state, route, pool])(read({ verdict: 'started', reason: 'started', login: 'pro', vendor: 'codex' })),
    ['running', { vendor: 'codex', login: 'pro' }, { vendor: 'codex', login: 'pro' }]);
  t('one no start was due for is settled', (({ state, next }) => [state, next])(read({ verdict: 'skipped', reason: 'shipped' })), ['settled', null]);
  t('a full slot waits for one, on the pass\'s own evidence', (({ state, next, evidence }) => [state, next.event, evidence.from])(read({ reason: 'slots' })), ['waiting', 'capacity-frees', 'pass']);
  t('the pace holds the pool', read({ reason: 'pacing' }).state, 'pool');
  t('no line is no projection', nextActivities(null), null);
}

// ---- rolled back, a pass writes its line without what this adds: every ticket still reads held or unknown
{
  const { line } = pass();
  const { next_pass_at: due, next_check: check, ...rest } = line;
  const older = { ...rest, candidates: line.candidates.map(({ stage, pool, stage_wait: wait, ...r }) => r) };
  t('rollback: the new fields were there to leave out', [due != null, check != null], [true, true]);
  t('rollback: none reads ready or names a route', nextActivities(older, { now: NOW }).activities.every((a) => ['pool', 'waiting', 'unknown'].includes(a.state) && a.route === null), true);
  t('rollback: and with no usage in the line, one held on usage is unknown', nextActivities({ ...older, usage: undefined }, { now: NOW }).activities.filter((a) => a.reason === 'usage').every((a) => a.state === 'unknown'), true);
}

// ---- Usage leaves out what the queue has moved on since the pass
{
  const { state } = pass();
  const q = { tickets: { 'A-1': { state: 'running' }, 'A-2': { state: 'parked' }, 'A-4': { state: 'triaged' } } };
  t('a ticket started, parked or gone since the pass is left out', batchActivities([{ stateDir: state, q }, { stateDir: join(root, 'none'), q }, { q }], NOW).map((a) => a.key), ['A-4']);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
