// suite: route performance (what an attempt is, who an acceptance is credited to, and each plan's share of its cost)
// layer: L1
// covers: desk/bin/route-performance.mjs desk/bin/ticket-records.mjs desk/bin/quantile.mjs
// Made-up attemptOutcomes answers and ledger lines, then, on a throwaway HOME, a large made-up ledger and tickets
// worked in more than one batch. What the other records on disk say is read in test_desk_ui_models.mjs.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';

const HOME = scratch('route-performance-');
Object.assign(process.env, { HOME, DESK_HOME: join(HOME, 'deskhome'), DESK_CONFIG_ROOT: join(HOME, 'config'), DESK_MACHINE: join(HOME, 'machine.md'), DESK_USAGE_DIR: join(HOME, 'usage'), DESK_COST_DIR: join(HOME, 'costs'),
  DESK_MERGE_LOG: join(HOME, 'merges.jsonl'), DESK_BILLING: join(HOME, 'billing.md') });
const { cohortOf, planShares, readPerformance, ticketAttempts } = await import('../desk/bin/route-performance.mjs');
const { windowPoints } = await import('../desk/bin/usage-ledger.mjs');
const { wilson } = await import('../desk/bin/quantile.mjs');
const { batchPaths } = await import('../desk/bin/desk-env.mjs');
const { BENCH_ONLY_PROFILE, setSizingRows } = await import('../desk/bin/machine.mjs');
const { launchAttempt } = await import('../desk/bin/model-router-evidence.mjs');
const { writeStopRow } = await import('../desk/bin/worker-stop.mjs');

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const at = (h, d = 10) => `2026-11-${d}T${String(h).padStart(2, '0')}:00:00Z`;
// One start `n` of a ticket, an hour long from `n` o'clock, and its ledger line.
const start = (n, more = {}) => ({ session: `s${n}`, at: at(n), kind: 'fresh', path: 'main', start_stage: '0', usd: 1, result: { class: 'done', at: at(n + 1), cut: null }, held: [], lines: [`l${n}`], in_ledger: !more.lines || more.lines.length > 0, ...more });
const line = (n, more = {}) => ({ id: `l${n}`, repo: 'acme__web', ticket: 'WEB-1', session: `s${n}`, run: `s${n}`, runner: 'claude', login: 'plan', model: 'pro', actual_model: 'pro', effort: 'high', started_at: at(n), ended_at: at(n + 1), ms: 1_800_000, usd: 1, ...more });
const merge = (n) => ({ pr: 7, head: 'c'.repeat(40), at: at(n) });
const ticket = (starts, { accepted = [], tries = [], lines = starts.map((_, i) => line(i + 1)) } = {}) => ticketAttempts({ outcome: { repo: 'acme__web', ticket: 'WEB-1', attempts: starts, accepted }, lines, tries });
const ended = (as) => as.map((a) => [a.activity, a.outcome]);

// ---- what one attempt is
const whole = ticket([start(1), start(2, { kind: 'resumed', path: 'handoff', start_stage: '4b' }), start(3, { kind: 'resumed', start_stage: '7' })], { accepted: [merge(5)] });
t('a handoff and a resume carry their attempt on: one attempt, all of its cost and time', whole.map((a) => [a.outcome, a.usd, a.elapsed_ms, a.active_ms]), [['accepted', 3_000_000, 3 * 3_600_000, 5_400_000]]);
t('a start from before launch evidence is told by its stage', ended(ticket([start(1, { kind: 'unknown' }), start(2, { kind: 'unknown', start_stage: '4b' }), start(3, { kind: 'unknown', start_stage: 'task' })])), [['build', 'again'], ['build', 'open']]);
t('a start that never ran is no attempt, and one still running is not counted yet', ended(ticket([start(1, { held: ['not_started'] }), start(2), start(3, { kind: 'fix', lines: [], usd: null })], { lines: [line(2)] })), [['build', 'again']]);
t('an attempt with a run whose cost is unknown has none, never the rest of it', ticket([start(1), start(2, { kind: 'resumed', usd: null })])[0].usd, null);

// ---- AC1: one completion
const twice = ticket([start(1), start(3, { kind: 'fix' })], { accepted: [merge(6), merge(8)], tries: [{ kind: 'checks', at: at(2) }], lines: [line(1), line(3)] });
t('AC1 a head accepted after two attempts is one completion, the second attempt\'s, and the first says why it was not', ended(twice), [['build', 'checks'], ['build', 'accepted']]);
t('a review try after the build does not take the build\'s acceptance', ended(ticket([start(1), start(2, { kind: 'no_code' })], { accepted: [merge(5)] })), [['build', 'accepted'], ['review', 'accepted']]);
t('a merge with evidence missing is unverified, never accepted', ended(ticket([start(1, { held: ['model_unverified'] })], { accepted: [merge(5)] })), [['build', 'unverified']]);
t('each attempt is judged on its own evidence, not on that of a review before the merge, nor a review on its build\'s', [[['model_unverified'], []], [[], ['no_result']]].map(([build, review]) => ended(ticket([start(1, { held: build }), start(2, { kind: 'no_code', held: review })], { accepted: [merge(5)] }))),
  [[['build', 'unverified'], ['review', 'accepted']], [['build', 'accepted'], ['review', 'unverified']]]);
const died = { held: ['cost_unknown'], usd: null, result: { class: 'killed', at: at(2), cut: 'died' } };
t('a session that died has no cost but is a failure all the same, and an acceptance with no cost is one too', [ended(ticket([start(1, died), start(3, { kind: 'restarted' })], { accepted: [merge(6)], lines: [line(1, { usd: null }), line(3)] })), ended(ticket([start(1, { held: ['cost_unknown'], usd: null })], { accepted: [merge(5)] }))],
  [[['build', 'died'], ['build', 'accepted']], [['build', 'accepted']]]);
t('what cut an attempt short comes before what the next was for', ended(ticket([start(1, { result: { class: 'killed', at: at(2), cut: 'usage_limit' } }), start(2, { kind: 'restarted' }), start(3, { kind: 'restarted', result: { class: 'failed', at: at(4), cut: null } })])), [['build', 'usage_limit'], ['build', 'again'], ['build', 'failed']]);
const late = (n, day) => line(n, { started_at: `2026-${day}T01:00:00Z`, ended_at: `2026-${day}T02:00:00Z` });
const across = ticketAttempts({ outcome: { repo: 'acme__web', ticket: 'WEB-1', attempts: [start(1, { at: '2026-11-30T01:00:00Z' }), start(2, { at: '2026-12-01T01:00:00Z', kind: 'fix' }), start(3, { at: '2027-01-05T01:00:00Z', kind: 'fix' })],
  accepted: [{ ...merge(1), at: '2026-12-02T00:00:00Z' }] }, lines: [late(1, '11-30'), late(2, '12-01'), { ...late(3, '12-01'), started_at: '2027-01-05T01:00:00Z', ended_at: '2027-01-05T02:00:00Z' }] });
t('AC1 the attempts that led to an acceptance count in its month, whatever month each ended in, and one after it in its own', across.map((a) => [a.month, a.outcome]), [['2026-12', 'again'], ['2026-12', 'accepted'], ['2027-01', 'open']]);

// ---- cloud sessions: no cost, no proven model, and a fix goes to the session that is already live
const cloud = (n, more = {}) => line(n, { location: 'cloud', usd: null, actual_model: null, ...more }), held = ['model_unverified', 'cost_unknown'];
t('work that could never count as accepted does not count as failed either', ended(ticket([start(1, { held, usd: null }), start(2, { kind: 'restarted', held, usd: null })], { accepted: [merge(5)], lines: [cloud(1), cloud(2)] })), [['build', 'unverified'], ['build', 'unverified']]);
t('and one still waiting is open, whatever is held against it', ended(ticket([start(1, { held: ['no_result'], result: null })])), [['build', 'open']]);
const live = ticket([start(1, { path: 'cloud', held, usd: null }), start(3, { session: 's1', kind: 'fix', path: 'cloud', held, usd: null, lines: [] }), start(4, { session: 's1', kind: 'fix', path: 'cloud', held, usd: null, lines: [] })], { accepted: [merge(6)], lines: [cloud(1)] });
t('a fix sent to a live cloud session is another attempt, on its route, with a cost and times nobody recorded', live.map((a) => [a.host, a.model, a.runs.length, a.usd, a.elapsed_ms, a.retry]), [['cloud', 'pro', 1, null, 3_600_000, false], ['cloud', 'pro', 0, null, null, true], ['cloud', 'pro', 0, null, null, true]]);
t('a cloud run\'s time from start to end is not given as active time', live[0].active_ms, null);

// ---- AC2: a cohort
const many = (n, outcome, more = {}) => Array.from({ length: n }, (_, i) => ({ repo: 'acme__web', ticket: `${outcome}-${i}`, outcome, usd: 500_000, plan: { low: 400_000, high: 600_000 }, elapsed_ms: 1_800_000, active_ms: 600_000, before: [], ...more }));
t('AC2 nineteen attempts give a count and no figure', cohortOf(many(19, 'accepted')), { attempts: 19, needed: 20, enough: false, open: 0, unverified: 0, result: null });
t('AC2 and open or unverified ones do not make up the number', cohortOf([...many(19, 'accepted'), ...many(4, 'open'), ...many(2, 'unverified')]), { attempts: 19, needed: 20, enough: false, open: 4, unverified: 2, result: null });
const { result } = cohortOf([...many(20, 'accepted'), ...many(3, 'checks'), ...many(2, 'usage_limit', { usd: null, plan: { why: ['run_use_unread'] } })]);
t('25 attempts, 20 accepted, with the interval the board shows', [result.accepted, result.rate, result.interval.map((x) => Math.round(x * 100)), result.outcomes.map((o) => [o.outcome, o.attempts])], [20, 0.8, [61, 91], [['accepted', 20], ['checks', 3], ['usage_limit', 2]]]);
t('a cost some attempts did not record says how many, and the plan\'s share is then unknown with its reason', [result.spend, result.plan_why], [{ api: { value: 11_500_000, missing: 2 }, plan: null }, ['run_use_unread']]);
t('an acceptance after a retry is one though a filter or the month leaves the first attempt out', cohortOf([...many(19, 'accepted'), twice[1]]).result.retried, 1);
const ledBy = (usd, row) => ticket([start(1, { held: ['model_unverified'], ...row }), start(3, { kind: 'fix' })], { accepted: [merge(6)], lines: [line(1, { usd }), line(3)] });
const paid = [ledBy(1, {}), ledBy(null, { usd: null })].map((as) => cohortOf([...many(19, 'accepted'), ...as]));
t('AC1 an unverified attempt that led to an acceptance is in no count but its own, and its cost and time are in the acceptance\'s, or said to be missing', paid.map(({ attempts, unverified, result: r }) => [attempts, unverified, r.accepted, r.spend.api, r.elapsed_ms.value, r.outcomes[0].spend.api]),
  [[20, 1, 20, { value: 11_500_000, missing: 0 }, 11.5 * 3_600_000, { value: 11_500_000, missing: 0 }], [20, 1, 20, { value: 10_500_000, missing: 1 }, 11.5 * 3_600_000, { value: 10_500_000, missing: 1 }]]);
t('AC1 and they stay with it where a filter leaves the first attempt out', cohortOf([...many(19, 'accepted'), ledBy(1, {})[1]]).result.spend.api.value, 11_500_000);
t('no attempts have no interval', wilson(0, 0), null);

// ---- a plan's share: 40 points of the 7-day limit are this ticket's, 20 another owner's, of a $200 fee
const used = (from, points) => ({ windows: { readings: 2, start: { seven_day: { utilization: from, resetsAt: 1795500000 } }, end: { seven_day: { utilization: from + points / 100, resetsAt: 1795500000 } } } });
const lines = [line(1, used(0, 30)), line(2, used(0.3, 10)), line(5, { ...used(0.4, 20), id: 'other', repo: 'employer__app', ticket: 'EMP-1', run: 'e1' })];
const snap = (d, h, u, resets) => ({ v: 1, day: `2026-${d}`, at: `2026-${d}T${h}:00Z`, kind: 'claude', name: 'plan', read_at: `2026-${d}T${h}:00Z`, windows: { seven_day: { used: u, resets_at: `2026-${resets}T00:00:00Z` } }, why: null });
const shares = (o = {}) => planShares({ now: Date.parse('2026-12-02T00:00:00Z'), lines, pointsOf: (l) => ({ five_hour: null, seven_day: windowPoints(l) }),
  snapshots: [snap('11-01', '00:00', 0, '11-08'), snap('11-07', '23:00', 60, '11-08'), snap('11-15', '00:30', 0, '11-22'), snap('11-21', '00:00', 40, '11-22'), snap('12-01', '00:00', 0, '12-06')],
  billing: { rows: [{ kind: 'claude', name: 'plan', month: '2026-11', fee: 200, overage: 0 }], errors: [] }, ...o });
const of = (runs) => ({ runs, all_runs: runs.length > 0 });
const [first, second, theirs] = lines.map((l) => shares()(of([l])));
t('AC1 each run carries its part of the fee by the points it used, and an attempt the sum of its runs', [Math.abs(first.low - 3 * second.low) <= 2, Math.abs(shares()(of(lines.slice(0, 2))).high - first.high - second.high) <= 2, first.low < first.high], [true, true, true]);
t('and every owner\'s runs together carry no more than the fee', first.high + second.high + theirs.high <= 200_000_000, true);
t('a month still going, and an attempt with no run of its own, each say why', [shares({ now: Date.parse('2026-11-20T00:00:00Z') })(of([lines[0]])), shares()(of([]))], [{ why: ['month_not_over'] }, { why: ['run_use_unread'] }]);
// A start with no ledger line, as a killed session's: `gone` in a session of its own, or a resume of session 1 its line does not hold.
const gone = { lines: [], usd: null, held: ['model_unverified', 'cost_unknown'], result: { class: 'killed', at: at(3), cut: null } };
const partly = [[start(1), start(2, { kind: 'resumed', ...gone })], [start(1, { in_ledger: false, usd: null, held: ['cost_unknown'] })]].map((starts) => ticket(starts, { accepted: [merge(5)], lines: [lines[0]] })[0]);
t('AC1 an attempt with a start no run holds has no share, and says so, never the share of its other runs', partly.map((a) => [a.runs.length, a.usd, shares()(a)]), [[1, null, { why: ['run_use_unread'] }], [1, null, { why: ['run_use_unread'] }]]);
const unseen = ticket([start(1, gone), start(2, { kind: 'restarted' })], { accepted: [merge(5)], lines: [lines[1]] });
const [heir] = unseen.map((a) => ({ ...a, plan: shares()(a), before: a.before.map((b) => ({ ...b, plan: shares()(b) })) })), { result: led } = cohortOf([...many(19, 'accepted'), heir]);
t('AC1 and an attempt with no line at all is not listed, but the acceptance it led to says its spend and time are missing', [ended(unseen), heir.plan.low > 0, led.spend, led.elapsed_ms.missing, led.plan_why], [[['build', 'accepted']], true, { api: { value: 10_500_000, missing: 1 }, plan: null }, 1, ['run_use_unread']]);
const december ={ ...line(6, used(0, 30)), started_at: '2026-12-03T01:00:00Z', ended_at: '2026-12-03T02:00:00Z' };
const both = shares({ now: Date.parse('2027-01-02T00:00:00Z'), lines: [...lines, december], snapshots: [snap('11-01', '00:00', 0, '11-08'), snap('11-07', '23:00', 60, '11-08'), snap('12-01', '00:00', 0, '12-08'), snap('12-07', '23:00', 30, '12-08')],
  billing: { rows: ['2026-11', '2026-12'].map((month) => ({ kind: 'claude', name: 'plan', month, fee: 200, overage: 0 })), errors: [] } });
t('AC1 an attempt with runs in two months takes each one\'s part of its own month\'s fee', [both(of([lines[0]])), both(of([december]))].reduce((n, x) => n + x.high, 0) - both(of([lines[0], december])).high, 0);

// ---- a busy ledger: 9,000 runs of two owners over three months, 3,000 of them in the month read
mkdirSync(join(HOME, 'costs'), { recursive: true });
const iso = (ms) => new Date(ms).toISOString();
const busy = Array.from({ length: 9_000 }, (_, i) => {
  const from = Date.UTC(2026, 8 + Math.floor(i / 3_000), 2) + (i % 3_000) * 720_000;
  return line(i, { v: 1, id: `b${i}`, run: `b${i}`, session: `b${i}`, repo: i % 2 ? 'acme__web' : 'employer__app', ticket: `T-${Math.floor(i / 4)}`, login: `login-${i % 4}`, account: `a${i % 4}@x.io`, batch: null, started_at: iso(from), ended_at: iso(from + 3_600_000), ...used(0, 5) });
});
writeFileSync(join(HOME, 'costs', 'usage.jsonl'), `${busy.map((l) => JSON.stringify(l)).join('\n')}\n`);
const began = performance.now();
const month = readPerformance({ repos: ['acme__web'], now: Date.parse('2026-12-20T00:00:00Z') });
const took = Math.round(performance.now() - began);
t('a month of 3,000 runs among 9,000 is read in seconds, and holds one owner\'s alone', [took < 8_000 ? 'in time' : `${took} ms`, month.month, month.months, month.attempts.length > 0, month.attempts.some((a) => a.repo !== 'acme__web')], ['in time', '2026-11', ['2026-11', '2026-10', '2026-09'], true, false]);
console.log(`     read in ${took} ms`);

// ---- a ticket whose starts are in batches its ledger lines do not name
const REPO = 'acme__moved';
// Start `n` of ticket `key` as its batch `name` recorded it, and, unless `batch` is undefined, its line naming `batch`
// with `more` over it.
function ran(key, n, name, batch, more = {}) {
  const { state, queue } = batchPaths(REPO, name), session = `${key}-${n}`;
  for (const d of [join(state, 'workers'), dirname(queue)]) mkdirSync(d, { recursive: true });
  if (!existsSync(queue)) writeFileSync(queue, JSON.stringify({ batch: name, tickets: {} }));
  launchAttempt(state, { key }, { kind: n > 1 ? 'restarted' : 'fresh', configured: 'opus', drawn: 'opus', now: () => Date.parse(at(n)) }).end('spawned', { session });
  appendFileSync(join(state, 'workers', `${key}.runs.jsonl`), `${JSON.stringify({ ticket: key, session, at: at(n) })}\n`);
  writeStopRow(join(state, 'workers', `${key}.exit.json`), session, { class: 'done', at: at(n + 1) });
  if (batch !== undefined) appendFileSync(join(HOME, 'costs', 'usage.jsonl'), `${JSON.stringify(line(n, { v: 1, id: session, repo: REPO, ticket: key, session, run: session, batch, at: at(n + 1), start: 'fresh', start_stage: '0', ...more }))}\n`);
}
ran('MOV-1', 1, 'EPIC-1');
ran('MOV-1', 3, 'EPIC-2', 'EPIC-2');
ran('MOV-2', 1, 'EPIC-1', null);
// A line written before it recorded the model its session named, which its worker log still does.
ran('OLD-1', 1, 'EPIC-1', 'EPIC-1', { actual_model: undefined });
const logs = join(batchPaths(REPO, 'EPIC-1').state, 'logs');
mkdirSync(logs, { recursive: true });
writeFileSync(join(logs, 'OLD-1.log'), `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'OLD-1-1', model: 'pro' })}\n`);
for (const key of ['MOV-1', 'MOV-2', 'OLD-1']) appendFileSync(process.env.DESK_MERGE_LOG, `${JSON.stringify({ at: at(8), repo: 'acme/moved', pr: '7', sha: 'c'.repeat(40), by: 'merger', event: 'merged', ticket: key })}\n`);
const moved = readPerformance({ repos: [REPO], now: Date.parse('2026-12-20T00:00:00Z') }).attempts;
const [split, renamed] = ['MOV-1', 'MOV-2'].map((key) => moved.filter((a) => a.ticket === key));
t('AC1 a start with no line, in a batch none of the ticket\'s lines name, is said to be missing from the acceptance it led to', split.map((a) => [a.outcome, a.retry, a.usd, a.before.map((b) => [b.outcome, b.usd, b.plan])]), [['accepted', true, 1_000_000, [['unverified', null, { why: ['run_use_unread'] }]]]]);
const { result: carried } = cohortOf([...many(19, 'accepted'), ...split]);
t('AC1 and its cohort counts one missing cost, a retry and no plan share', [carried.spend, carried.retried], [{ api: { value: 10_500_000, missing: 1 }, plan: null }, 1]);
t('a ticket whose batch was moved after its lines were written keeps its evidence, and its acceptance', renamed.map((a) => [a.outcome, a.usd, a.before.length]), [['accepted', 1_000_000, 0]]);
t('a ticket whose line does not name its model is accepted on what its worker log says, not left unverified', moved.filter((a) => a.ticket === 'OLD-1').map((a) => a.outcome), ['accepted']);

// ---- an account marked as shared with another computer while the app is open, on a login of its own: one run whose use
// nobody read leaves its whole plan's shares unknown
ran('SHR-1', 12, 'EPIC-1', 'EPIC-1', { ...used(0, 30), login: 'pooled', account: 'p@x.io' });
writeFileSync(process.env.DESK_BILLING, '| Tool | Name | Month | Fee (USD) | Overage (USD) |\n|---|---|---|---|---|\n| claude | pooled | 2026-11 | 200 | 0 |\n');
mkdirSync(process.env.DESK_USAGE_DIR, { recursive: true });
writeFileSync(join(process.env.DESK_USAGE_DIR, 'quota-snapshots.jsonl'), `${[snap('11-01', '00:00', 0, '11-08'), snap('11-07', '23:00', 60, '11-08'), snap('11-15', '00:30', 0, '11-22'), snap('11-21', '00:00', 40, '11-22'), snap('12-01', '00:00', 0, '12-06')].map((s) => JSON.stringify({ ...s, name: 'pooled' })).join('\n')}\n`);
const planNow = (shared) => {
  writeFileSync(process.env.DESK_MACHINE, setSizingRows(BENCH_ONLY_PROFILE, [{ key: 'shared-accounts', value: shared, why: 'a test' }]));
  return readPerformance({ repos: [REPO], now: Date.parse('2026-12-20T00:00:00Z') }).attempts.find((a) => a.ticket === 'SHR-1').plan;
};
t('AC1 a run\'s share of its plan goes as soon as its account is marked as shared, whose use may be another computer\'s, and comes back with it', ['off', 'p@x.io', 'off', 'p@x.io until soon'].map((v) => planNow(v).low > 0), [true, false, true, false]);

console.log(fails ?`${fails} FAILED` : 'all route performance checks passed');
process.exit(fails ? 1 : 0);
