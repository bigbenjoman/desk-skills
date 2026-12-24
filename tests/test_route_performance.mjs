// suite: route performance (what an attempt is, who an acceptance is credited to, and each plan's share of its cost)
// layer: L1
// covers: desk/bin/route-performance.mjs desk/bin/quantile.mjs
// Made-up attemptOutcomes answers and ledger lines; the records on disk are read in test_desk_ui_models.mjs.
import { cohortOf, planShares, ticketAttempts } from '../desk/bin/route-performance.mjs';
import { windowPoints } from '../desk/bin/usage-ledger.mjs';
import { wilson } from '../desk/bin/quantile.mjs';

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const at = (h, d = 10) => `2026-11-${d}T${String(h).padStart(2, '0')}:00:00Z`;
// One start `n` of a ticket, an hour long from `n` o'clock, and its ledger line.
const start = (n, more = {}) => ({ session: `s${n}`, at: at(n), kind: 'fresh', path: 'main', start_stage: '0', usd: 1, result: { class: 'done', at: at(n + 1), cut: null }, held: [], lines: [`l${n}`], ...more });
const line = (n, more = {}) => ({ id: `l${n}`, repo: 'acme__web', ticket: 'WEB-1', session: `s${n}`, run: `s${n}`, runner: 'claude', login: 'plan', model: 'pro', actual_model: 'pro', effort: 'high', started_at: at(n), ended_at: at(n + 1), ms: 1_800_000, usd: 1, ...more });
const merge = (n, held = []) => ({ pr: 7, head: 'c'.repeat(40), at: at(n), held });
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
t('a merge with evidence missing is unverified, never accepted', ended(ticket([start(1)], { accepted: [merge(5, ['model_unverified'])] })), [['build', 'unverified']]);
t('what cut an attempt short comes before what the next was for', ended(ticket([start(1, { result: { class: 'killed', at: at(2), cut: 'usage_limit' } }), start(2, { kind: 'restarted' }), start(3, { kind: 'restarted', result: { class: 'failed', at: at(4), cut: null } })])), [['build', 'usage_limit'], ['build', 'again'], ['build', 'failed']]);

// ---- AC2: a cohort
const many = (n, outcome, more = {}) => Array.from({ length: n }, (_, i) => ({ repo: 'acme__web', ticket: `${outcome}-${i}`, outcome, usd: 500_000, plan: { low: 400_000, high: 600_000 }, elapsed_ms: 1_800_000, active_ms: 600_000, ...more }));
t('AC2 nineteen attempts give a count and no figure', cohortOf(many(19, 'accepted')), { attempts: 19, needed: 20, enough: false, open: 0, unverified: 0, result: null });
t('AC2 and open or unverified ones do not make up the number', cohortOf([...many(19, 'accepted'), ...many(4, 'open'), ...many(2, 'unverified')]), { attempts: 19, needed: 20, enough: false, open: 4, unverified: 2, result: null });
const { result } = cohortOf([...many(20, 'accepted'), ...many(3, 'checks'), ...many(2, 'usage_limit', { usd: null, plan: { why: ['run_use_unread'] } })]);
t('25 attempts, 20 accepted, with the interval the board shows', [result.accepted, result.rate, result.interval.map((x) => Math.round(x * 100)), result.outcomes.map((o) => [o.outcome, o.attempts])], [20, 0.8, [61, 91], [['accepted', 20], ['checks', 3], ['usage_limit', 2]]]);
t('a cost some attempts did not record says how many, and the plan\'s share is then unknown with its reason', [result.spend, result.plan_why], [{ api: { value: 11_500_000, missing: 2 }, plan: null }, ['run_use_unread']]);
t('no attempts have no interval', wilson(0, 0), null);

// ---- a plan's share: 40 points of the 7-day limit are this ticket's, 20 another owner's, of a $200 fee
const used = (from, points) => ({ windows: { readings: 2, start: { seven_day: { utilization: from, resetsAt: 1795500000 } }, end: { seven_day: { utilization: from + points / 100, resetsAt: 1795500000 } } } });
const lines = [line(1, used(0, 30)), line(2, used(0.3, 10)), line(5, { ...used(0.4, 20), id: 'other', repo: 'employer__app', ticket: 'EMP-1', run: 'e1' })];
const snap = (d, h, u, resets) => ({ v: 1, day: `2026-${d}`, at: `2026-${d}T${h}:00Z`, kind: 'claude', name: 'plan', read_at: `2026-${d}T${h}:00Z`, windows: { seven_day: { used: u, resets_at: `2026-${resets}T00:00:00Z` } }, why: null });
const shares = (o = {}) => planShares({ month: '2026-11', now: Date.parse('2026-12-02T00:00:00Z'), lines, pointsOf: (l) => ({ five_hour: null, seven_day: windowPoints(l) }),
  snapshots: [snap('11-01', '00:00', 0, '11-08'), snap('11-07', '23:00', 60, '11-08'), snap('11-15', '00:30', 0, '11-22'), snap('11-21', '00:00', 40, '11-22'), snap('12-01', '00:00', 0, '12-06')],
  billing: { rows: [{ kind: 'claude', name: 'plan', month: '2026-11', fee: 200, overage: 0 }], errors: [] }, ...o });
const of = (runs) => ({ runs });
const [first, second, theirs] = lines.map((l) => shares()(of([l])));
t('AC1 each run carries its part of the fee by the points it used, and an attempt the sum of its runs', [Math.abs(first.low - 3 * second.low) <= 2, Math.abs(shares()(of(lines.slice(0, 2))).high - first.high - second.high) <= 2, first.low < first.high], [true, true, true]);
t('and every owner\'s runs together carry no more than the fee', first.high + second.high + theirs.high <= 200_000_000, true);
t('a month still going, a run with no reading and a run of another month each say why', [shares({ now: Date.parse('2026-11-20T00:00:00Z') })(of([lines[0]])), shares()(of([line(9, { ended_at: '2026-12-01T01:00:00Z' })]))], [{ why: ['month_not_over'] }, { why: ['other_month'] }]);

console.log(fails ? `${fails} FAILED` : 'all route performance checks passed');
process.exit(fails ? 1 : 0);
