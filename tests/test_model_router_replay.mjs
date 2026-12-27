// suite: model router policy replay (frozen evidence, estimates by cohort, the simulated queue and its limits)
// layer: L2
// covers: desk/bin/model-router-replay.mjs desk/bin/model-router-freeze.mjs desk/bin/model-router-report.mjs desk/bin/model-router-trial.mjs
// Made-up evidence in the frozen shape, made-up schedules for the simulation, and made-up records for the freeze:
// first as plain rows, then on a throwaway HOME as the ledger, pass log and observer store the two commands read.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchAttempt } from '../desk/bin/model-router-evidence.mjs';
import { freezeEvidence, writeEvidence } from '../desk/bin/model-router-freeze.mjs';
import { auditFile } from '../desk/bin/model-router-observe.mjs';
import { PICKED, POLICIES, checkReplay, digestOf, measure, renderReplay, replayReport as fullReport, simulate } from '../desk/bin/model-router-replay.mjs';
import { parseArgs } from '../desk/bin/model-router-trial.mjs';
import { writeStopRow } from '../desk/bin/worker-stop.mjs';
import { scratch } from './scratch.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const throws = (f) => { try { f(); return null; } catch (e) { return e.message; } };
// The commands below draw in full; a check of what a report says needs far fewer.
const replayReport = (e) => fullReport(e, { draws: 200 });
const round = (n) => (n === null ? null : Math.round(n * 1000) / 1000);

const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const KIMI = 'opencode-go/kimi-k3.1-pro@claude-code:high';
const CODEX = 'codex/gpt-6.1-sol@codex:high';
const HOUR = 3_600_000, MIN = 60_000;
const FROM = '2026-12-01T00:00:00.000Z', UNTIL = '2026-12-15T00:00:00.000Z';

// ---- evidence ------------------------------------------------------------------------------------
const pick = (route, reason = route ? 'order' : 'not_observed') => ({ route, reason });
const kase = (i, over = {}) => ({ id: `c${i}`, kind: 'story', size: 'M', ready: i * HOUR, start: i * HOUR + 10 * MIN, ran: OPUS, settled: true, accepted: true, first_time: true,
  elapsed_ms: 2 * HOUR, usd: 20, ...over,
  picks: { opus: pick(OPUS, 'fixed'), kimi: pick(KIMI, 'fixed'), deterministic: pick(OPUS), jev: pick(KIMI, 'rule'), hybrid: pick(OPUS), auto_router: pick(null, 'not_run'), ...over.picks } });
const comparator = (policy, over = {}) => ({ policy, name: `the ${policy} policy`, version: '1', licence: 'MIT', source: null, unsupported: [], ...over });
const freeze = (body) => ({ ...body, digest: digestOf(body) });
const evidence = ({ cases, comparators = POLICIES.map((p) => comparator(p)), ...over }) => freeze({ v: 1, seed: 7, slots: 2, fx: { gbp: 0.5, as_of: '2026-12-01' }, notes: [],
  window: { from: FROM, until: UNTIL, days: 14, covered_days: 14 }, comparators, closures: [], wakes: [], unread: 0, cases, ...over });
// Twenty tickets that ran on Opus, half of them accepted first time, and twenty on Kimi, all of them: Kimi took half the time
// at a quarter of the price.
const kimiRan = { ran: KIMI, elapsed_ms: HOUR, usd: 5 };
const both = Array.from({ length: 40 }, (_, i) => kase(i + 1, i % 2 ? kimiRan : { first_time: i % 4 === 0 }));

{
  const e = evidence({ cases: both });
  t('the fixture is valid evidence', checkReplay(e), null);
  const r = replayReport(e);
  const [c] = r.cohorts, of = (p) => c.policies[p];
  t('AC1 tickets are reported by cohort, their kind and size', r.cohorts.map((x) => [x.cohort, x.tickets, x.settled]), [['story M', 40, 40]]);
  // Current: 40 heads in 60 hours, for $500 at 0.5 pounds, 30 of them first time.
  t('AC1 accepted heads per hour and per pound, and quality, of what ran', Object.values(of('current').figures).map((f) => round(f.value)), [round(40 / 60), round(40 / 250), 0.75]);
  t('AC1 each with a 95% interval around it', Object.values(of('current').figures).map((f) => f.interval[0] <= f.value && f.value <= f.interval[1] && f.interval[0] < f.interval[1]), [true, true, true]);
  t('AC1 every policy has a queue delay and idle minutes', POLICIES.slice(0, 6).map((p) => Number.isFinite(of(p).queue.delay_min) && of(p).queue.idle_min === 0), Array(6).fill(true));
  t('AC1 the delay as it was recorded stands beside them', c.recorded.delay_min, 10);
  // Every pick of Kimi: 20 seen, and 20 taken as the mean of those: 40 heads in 40 hours for $200.
  t('a pick that did not run is estimated from the tickets that ran on it', [of('kimi').observed, of('kimi').estimated, ...Object.values(of('kimi').figures).map((f) => round(f.value))], [20, 20, 1, 0.4, 1]);
  t('better by the whole interval is only eligible for confirmation, and says what was never seen', [of('kimi').verdict, of('kimi').why], ['eligible_for_confirmation', ['20 of 40 result(s) are estimates, never seen: eligible only for a paired trial, not a win']]);
  t('worse by the whole interval is a no-go', [of('opus').verdict, of('opus').why.length > 0], ['no_go', true]);
  t('the same picks give the same figures: the Jev arm chose Kimi and the control Opus throughout', [of('jev').figures.quality.value === of('kimi').figures.quality.value, of('deterministic').figures.quality.value === of('opus').figures.quality.value], [true, true]);
  t('the report repeats for the same evidence', JSON.stringify(replayReport(e)) === JSON.stringify(r), true);
  const same = replayReport(evidence({ cases: both.map((x) => ({ ...x, picks: { ...x.picks, hybrid: pick(x.ran) } })) })).cohorts[0].policies.hybrid;
  t('a policy that picked what ran has nothing to compare', [same.verdict, same.estimated, same.figures.quality.against.value], ['same_picks', 0, 0]);
  const two = replayReport(evidence({ cases: [...both, kase(41, { kind: 'bug', size: 'S' })] }));
  t('a cohort is judged on its own tickets alone', two.cohorts.map((x) => [x.cohort, x.policies.kimi.verdict, x.policies.kimi.missing]), [['bug S', 'not_comparable', { too_few_ran_on_it: 1 }], ['story M', 'eligible_for_confirmation', {}]]);
  const free = replayReport(evidence({ cases: both.map((x, i) => (i ? x : { ...x, usd: null })) })).cohorts[0].policies.current.figures;
  t('a cost nobody recorded leaves heads per pound unknown, never cheaper', [free.heads_per_gbp.value, free.heads_per_gbp.interval, round(free.heads_per_hour.value)], [null, null, round(40 / 60)]);
}

// ---- what cannot be compared ---------------------------------------------------------------------
{
  const r = replayReport(evidence({ cases: both })), auto = r.cohorts[0].policies.auto_router;
  t('AC3 a comparator never run has no figure and no claim', [auto.verdict, auto.figures, auto.missing, auto.queue], ['not_comparable', null, { not_run: 40 }, { delay_min: null, idle_min: null }]);
  const bare = evidence({ cases: both, comparators: POLICIES.map((p) => comparator(p, p === 'kimi' ? { licence: null, unsupported: ['fix tries'] } : {})) });
  const u = replayReport(bare), kimi = u.cohorts[0].policies.kimi;
  t('AC3 one with no licence is held back though its results are known and better', [kimi.verdict, kimi.figures, kimi.why[0]], ['not_comparable', null, 'no licence is recorded for it, so nothing of it is compared']);
  t('AC3 ... nor is its queue simulated', u.simulation.kimi.why, 'no licence is recorded for it');
  const text = renderReplay(u).join('\n');
  t('AC3 the report opens with the limitation, the version and what it does not support', [/kimi: the kimi policy, version 1, licence NONE RECORDED\n {6}does not support: fix tries\n {6}limitation: no licence is recorded/.test(text), /No verdict here is a win/.test(text)], [true, true]);
  const gap = replayReport(evidence({ cases: both.map((x, i) => (i ? x : { ...x, picks: { ...x.picks, jev: pick(null, 'disclosure_denied') } })) })), jev = gap.cohorts[0].policies.jev;
  t('AC3 one missing counterfactual withholds the policy\'s every figure in its cohort', [jev.verdict, jev.figures, jev.why], ['not_comparable', null, ['1 of 40 counterfactual(s) missing: disclosure_denied']]);
  t('AC3 ... and its queue, whose slots every ticket shares', gap.simulation.jev.why, '1 of 40 ticket(s) have no known length on its route');
  const few = replayReport(evidence({ cases: both.slice(0, 19) })).cohorts[0].policies.kimi;
  t('AC3 a small cohort keeps its figures and loses its verdict', [few.verdict, few.figures !== null, few.why], ['not_comparable', true, ['19 finished ticket(s), below the 20 a comparison needs']]);
  const short = replayReport(evidence({ cases: both, window: { from: FROM, until: UNTIL, days: 14, covered_days: 3.5 } }));
  t('AC3 records that reach under 14 days compare nothing', POLICIES.map((p) => short.cohorts[0].policies[p].verdict), ['baseline', ...PICKED.map(() => 'not_comparable')]);
}

// ---- what is refused, and what stays held --------------------------------------------------------
{
  const e = evidence({ cases: both });
  const refused = replayReport({ ...e, slots: 9 });
  t('evidence changed after it was frozen is refused, with no cohort', [refused.invalid, refused.cohorts], ['the evidence does not match its digest', []]);
  t('... and the report says inconclusive', renderReplay(refused).slice(1), ['  verdict: inconclusive', '    the evidence does not match its digest']);
  const bad = (over) => checkReplay(freeze({ ...e, digest: undefined, ...over }));
  t('a field it does not know, as a ticket key would be, is refused', bad({ cases: [{ ...both[0], ticket: 'RS-1' }] }), 'cases');
  t('an id that is not a plain count is refused', bad({ cases: [{ ...both[0], id: 'RS-1' }] }), 'cases');
  t('a pick of Fable is refused under any policy', bad({ cases: [{ ...both[0], picks: { ...both[0].picks, hybrid: pick('claude/claude-fable-5-2@claude-code:high') } }] }), 'cases');
  t('an unfinished ticket cannot carry a result', bad({ cases: [{ ...both[0], settled: false }] }), 'cases');
  t('a policy left out of the comparators is refused', bad({ comparators: e.comparators.slice(1) }), 'comparators');
  t('no evidence at all is refused', [null, [], {}].map((x) => replayReport(x).invalid), Array(3).fill('the evidence is invalid: version'));
  const open = replayReport(evidence({ cases: [...both, kase(41, { settled: false, accepted: null, first_time: null, elapsed_ms: 9 * HOUR })] })).cohorts[0];
  t('work with no verified result is counted as left out, and is in no figure', [open.unsettled, open.settled, round(open.policies.current.figures.heads_per_hour.value)], [1, 40, round(40 / 60)]);
  t('tickets with nothing read of them are said', renderReplay(replayReport(evidence({ cases: both, unread: 3 }))).filter((l) => /^ {2}3 more ticket\(s\) started in the window/.test(l)).length, 1);
  t('evidence with no ticket is a report of none', renderReplay(replayReport(evidence({ cases: [] }))).some((l) => /No ticket started in the window/.test(l)), true);
}

// ---- the simulation ------------------------------------------------------------------------------
const job = (id, ready, route, minutes) => ({ id, cohort: 'story M', ready: ready * MIN, route, ms: minutes * MIN });
const shut = (provider, from, until, kind) => ({ provider, from: from * MIN, until: until === null ? null : until * MIN, kind });
const ran = (runs) => runs.map((r) => [r.id, r.from / MIN, r.to / MIN, r.cut]);
const sim = (cases, o) => { const s = simulate(cases, o); return { ...s, ...measure(cases, s.runs, o) }; };
{
  // One slot. The outage at 30 ends Claude's run; Codex's ticket takes the slot, and Claude's starts again once both are free.
  const out = sim([job('c1', 0, OPUS, 60), job('c2', 10, CODEX, 20)], { slots: 1, closures: [shut('claude', 30, 90, 'outage')] });
  t('AC2 an outage ends its provider\'s run, other work takes the slot, and the ticket starts again as it lifts', ran(out.runs), [['c1', 0, 30, true], ['c2', 30, 50, false], ['c1', 90, 150, false]]);
  t('AC2 ... with no avoidable idle, no ticket claimed twice, and the ended run\'s late result refused', [out.idle_min, out.duplicates, out.stale, out.held], [0, [], 1, []]);
  t('... each start under a claim of its own', out.runs.map((r) => r.epoch), [1, 2, 3]);

  // A limit that lifts at 120 with nothing running, and a ticket that comes at 300.
  const jobs = [job('c1', 30, OPUS, 60), job('c2', 300, CODEX, 10)], limit = { slots: 2, closures: [shut('claude', 0, 120, 'limit')] };
  const reset = sim(jobs, limit);
  t('AC2 a reset with no worker running starts the waiting ticket at once', [ran(reset.runs)[0], reset.idle_min, reset.delay_min['story M']], [['c1', 120, 180, false], 0, [90, 0]]);
  const asleep = measure(jobs, [{ id: 'c1', route: OPUS, from: 300 * MIN, to: 360 * MIN, cut: false }, { id: 'c2', route: CODEX, from: 300 * MIN, to: 310 * MIN, cut: false }], limit);
  t('... and starts that slept through the reset would be measured idle for those three hours', [asleep.idle_min, asleep.idle_by], [180, { 'story M': 180 }]);
  const running = sim([job('c1', 0, OPUS, 60)], { slots: 1, closures: [shut('claude', 30, 90, 'limit')] });
  t('a limit ends no run already going', ran(running.runs), [['c1', 0, 60, false]]);

  const twice = sim([job('c1', 0, OPUS, 60), job('c2', 0, CODEX, 30), job('c3', 0, OPUS, 10)], { slots: 4, wakes: [0, 0, 0] });
  t('AC2 four wakes at once start each ticket once, a held claim refusing the rest', [ran(twice.runs), twice.duplicates, twice.refused, twice.idle_min], [[['c1', 0, 60, false], ['c2', 0, 30, false], ['c3', 0, 10, false]], [], 15, 0]);
  const both2 = [{ id: 'c1', route: OPUS, from: 0, to: 60 * MIN, cut: false }, { id: 'c1', route: OPUS, from: 5 * MIN, to: 60 * MIN, cut: false }];
  t('... and two runs of one ticket at once would be seen', measure([job('c1', 0, OPUS, 60)], both2, { slots: 4 }).duplicates, ['c1']);

  const never = sim([job('c1', 0, OPUS, 60), job('c2', 5, CODEX, 5)], { slots: 1, closures: [shut('claude', 0, null, 'outage')] });
  t('a ticket whose provider never reopens stays held, and is not moved to another or called idle', [ran(never.runs), never.held, never.idle_min], [[['c2', 5, 10, false]], ['c1'], 0]);

  const r = replayReport(evidence({ cases: both, slots: 1, closures: [{ provider: 'claude', from: 5 * HOUR, until: 30 * HOUR, kind: 'outage' }], wakes: [HOUR, HOUR, 30 * HOUR, 30 * HOUR] })).simulation;
  t('AC2 every policy\'s whole queue is replayed through an outage and doubled wakes with no idle and no double claim', POLICIES.slice(0, 6).map((p) => [r[p].idle_min, r[p].duplicates.length, r[p].held.length]), Array(6).fill([0, 0, 0]));
}

// ---- the freeze, from plain rows -----------------------------------------------------------------
const day = (d, h = 0, m = 0) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const NOW = Date.parse(UNTIL);
const FIXED = { opus: OPUS, kimi: KIMI };
const decision = { policy_digest: 'p1', control: { route: OPUS, reason: 'order' }, jev: { status: 'recommended', route: CODEX, reason: 'rule' },
  economic: { route: null, basis: 'hold', reason: 'order_absent', ranked: [], excluded: [] }, rejections: [{ route: KIMI, reasons: ['sensitive_disallowed', 'bench_unpassed'] }] };
{
  // An attempt as route-performance.mjs gives it: `run` its first session's ledger line, `runs` them all, `more` the later ones.
  // A Codex session's line names no model, so its attempt is `unverified` whether or not it merged.
  const attempt = (ticket, d, outcome, { run = {}, more = [], ...over } = {}) => {
    const line = (n, l) => ({ attempt: `${ticket}-${d}${n || ''}`, session: `${ticket}-${d}${n || ''}`, runner: 'claude', actual_model: 'claude-opus-5-5', effort: 'high', started_at: day(d, 1 + n), ...l });
    const runs = [run, ...more].map((l, n) => line(n, l));
    return { ticket, activity: 'build', outcome, retry: false, size: 'M', all_runs: true, elapsed_ms: HOUR, usd: 2_000_000, before: [], ...over, run: runs[0], runs };
  };
  const codex = { runner: 'codex', actual_model: null };
  const attempts = [
    attempt('RS-1', 5, 'checks'), attempt('RS-1', 6, 'accepted', { retry: true }), attempt('RS-1', 8, 'open', { retry: true }), attempt('RS-1', 5, 'accepted', { activity: 'review' }),
    attempt('RS-2', 7, 'open'), attempt('RS-3', 9, 'accepted', { run: { runner: 'opencode-go', actual_model: 'opencode-go/kimi-k3.1-pro' } }),
    attempt('RS-4', 4, 'accepted', { retry: true }), attempt('RS-5', 10, 'unverified', { run: { actual_model: null } }), attempt('RS-6', 11, 'accepted', { retry: true, before: [{ run: null, activity: 'build' }] }),
    attempt('RS-7', 12, 'unverified', { run: codex }), attempt('RS-7', 14, 'open', { run: codex, retry: true }), attempt('RS-8', 12, 'unverified', { run: { ...codex, started_at: day(12, 2) } }),
    attempt('RS-9', 13, 'accepted', { run: codex, more: [{}] }), attempt('RS-10', 13, 'accepted', { run: { started_at: day(13, 2) }, more: [{}] }),
    attempt('RS-11', 13, 'accepted', { run: { started_at: day(13, 3) }, all_runs: false }),
  ];
  const held = (key, over = {}) => ({ key, kind: 'new', verdict: 'held', reason: 'slots', ...over });
  const limited = { reason: 'usage', pool: { vendor: 'claude', login: 'default' } }, usage = { vendor: 'claude', login: 'default', resets_at: day(7, 5) };
  const passes = [{ at: '2026-11-20T00:00:00Z', batch: 'A', candidates: [] }, { at: day(3), batch: 'A', candidates: [held('RS-1')] }, { at: day(4), batch: 'A', candidates: [{ key: 'RS-1', kind: 'new', verdict: 'skipped', reason: 'question' }] },
    { at: day(5, 0, 30), batch: 'A', candidates: [held('RS-1')] }, { at: day(5, 0, 40), batch: 'B', candidates: [] }, { at: day(5, 1), batch: 'A', candidates: [{ key: 'RS-1', kind: 'new', verdict: 'started', vendor: 'claude' }] },
    { at: day(7, 0), batch: 'A', candidates: [held('RS-2', limited)], usage }, { at: day(7, 1), batch: 'A', candidates: [held('RS-2', limited)], usage },
    { at: day(7, 2), batch: 'A', candidates: [{ key: 'RS-1', kind: 'resume', verdict: 'started', vendor: 'claude' }] },
    { at: day(7, 3), batch: 'A', candidates: [{ key: 'RS-2', kind: 'new', verdict: 'started', vendor: 'claude' }] }];
  const lines = [{ attempt: 'RS-1-5', status: 'observed', decision }, { attempt: 'RS-3-9', status: 'skipped', skip: 'policy_invalid' }];
  const seen = { kind: 'story', observed_model: 'gpt-6.1-sol' };
  const launches = new Map([['RS-1-5', { kind: 'story', observed_model: null }], ...['RS-7-12', 'RS-7-14', 'RS-8-12', 'RS-9-13'].map((id) => [id, seen])]);
  const begun = (ticket, at) => [ticket, [{ attempt: `${ticket}-lost`, session: `${ticket}-lost`, at }]];
  const starts = new Map([begun('RS-4', '2026-11-28T00:00:00Z'), begun('RS-6', day(10, 12)), begun('RS-12', day(9)), begun('RS-13', '2026-11-28T00:00:00Z')]);
  const ended = new Map([['RS-5', null], ['RS-7', Date.parse(day(13))], ['RS-8', null]]);
  const make = (over = {}) => freezeEvidence({ attempts, launches, starts, lines, passes, ended, slots: 3, fixed: FIXED, now: NOW, ...over });
  const e = make();
  const [one, second, three, five, six, seven, eight, nine, ten, eleven] = e.cases;
  t('a ticket is one case with every attempt to its merge, in cost and time; one begun before the window is left out', [e.cases.length, one.id, one.elapsed_ms, one.usd, one.accepted, one.first_time], [10, 'c1', 2 * HOUR, 4, true, false]);
  t('a merge counts on a route that proves no model as a failure does, up to the merge', [seven, eight].map((c) => [c.ran, c.settled, c.accepted, c.first_time, c.usd]), [[CODEX, true, true, true, 2], [CODEX, true, false, false, 2]]);
  t('one whose sessions ran on two routes ran on neither, and two on one route ran on it', [nine.ran, nine.usd, ten.ran], [null, 2, OPUS]);
  t('one with a session missing from its attempt has no route, cost or time', [eleven.accepted, eleven.ran, eleven.usd, eleven.elapsed_ms], [true, null, null, null]);
  t('one whose first session left no line starts there, and is not accepted first time', [six.start / MIN, six.accepted, six.first_time], [(9 * 24 + 12) * 60, true, false]);
  t('a ticket with nothing read of it is counted, and one begun before the window is not', e.unread, 1);
  t('it was ready from the first pass since it last stopped waiting, whatever another batch passed over', [one.ready, one.start].map((x) => x / MIN), [4 * 1440 + 30, 4 * 1440 + 60]);
  t('each policy\'s pick is the shadow record\'s: a refused fixed route is no pick, nor is a hold', one.picks,
    { opus: { route: OPUS, reason: 'fixed' }, kimi: { route: null, reason: 'sensitive_disallowed' }, deterministic: { route: OPUS, reason: 'order' }, jev: { route: CODEX, reason: 'rule' }, hybrid: { route: null, reason: 'order_absent' }, auto_router: { route: null, reason: 'not_run' } });
  t('a start the observer has no decision for has no pick at all', [second, three].map((c) => PICKED.map((p) => c.picks[p].reason)), Array(2).fill([...Array(5).fill('not_observed'), 'not_run']));
  t('one still open has no result; one that ended with no merge has', [second.settled, second.accepted, five.settled, five.accepted], [false, null, true, false]);
  t('the route is the proven model\'s, and none where nothing proved it or an attempt left no line', [one.ran, three.ran, five.ran, six.ran, six.usd, six.first_time], [OPUS, KIMI, null, null, null, false]);
  const TP = 'vercel-token-pass', glm = `${TP}/zai/glm-5.3@claude-code:high`;
  const passed = make({ fixed: { ...FIXED, kimi: `${TP}/moonshotai/kimi-k3.1-pro@claude-code:high` }, attempts: [attempt('RS-3', 9, 'accepted', { run: { runner: TP, actual_model: `${TP}/zai/glm-5.3` } }), attempt('RS-1', 5, 'accepted', { run: { runner: TP, actual_model: 'zai/glm-5.3' } })],
    lines: [{ attempt: 'RS-1-5', status: 'observed', decision: { ...decision, jev: { ...decision.jev, route: glm } } }] });
  t('a Token Pass ticket ran on its route, its model named with its maker, and such a route may be a baseline and a pick', [passed.cases.map((c) => c.ran), passed.cases[0].picks.jev.route, checkReplay(passed)], [[glm, glm], glm, null]);
  t('... and the report counts both', replayReport(passed).cohorts.map((x) => x.tickets).reduce((a, n) => a + n, 0), 2);
  t('a usage limit closes its provider once, until new work starts there, and a resume shows nothing', e.closures, [{ provider: 'claude', from: 6 * 24 * HOUR, until: (6 * 24 + 3) * HOUR, kind: 'limit' }]);
  const other = { vendor: 'claude', login: 'login-2', resets_at: day(9) };
  const alone = make({ passes: [...passes, { at: day(8), batch: 'A', usage: other, candidates: [held('RS-1', { kind: 'resume', reason: 'usage', pool: { vendor: 'claude', login: 'login-2' } }), held('RS-3', { pool: limited.pool })] }] });
  t('... one on a login that only kept its own session waiting closes nothing, and is said', [alone.closures.length, alone.notes], [1, ['outages_unrecorded', 'slots_now', 'login_limits_left_out']]);
  // A Codex or OpenCode Go repo's pass reads the limit before the start, so its new ticket is held for having no login.
  const pinned = ['codex', 'go'].map((vendor) => make({ passes: [{ at: day(8), batch: 'A', usage: { vendor, login: 'pro', resets_at: day(8, 2) }, candidates: [held('RS-3', { reason: 'no-login', pool: { vendor, login: 'pro' } })] }] }));
  t('... one a Codex or OpenCode Go repo waits for closes it to its reset', pinned.map((x) => [x.closures, x.notes.includes('login_limits_left_out')]), ['codex', 'opencode-go'].map((provider) => [[{ provider, from: 7 * 24 * HOUR, until: (7 * 24 + 2) * HOUR, kind: 'limit' }], false]));
  const signedOut = make({ passes: [{ at: day(8), batch: 'A', usage: { vendor: 'codex', login: 'pro', resets_at: day(8, 2) }, candidates: [held('RS-3', { reason: 'no-login', pool: { vendor: 'codex', login: 'spare' } })] }] });
  t('... and a login signed out beside another\'s limit closes nothing', signedOut.closures, []);
  const moved = make({ passes: [...passes, { at: day(8), batch: 'A', usage: { ...usage, resets_at: day(8, 2) }, fallback: { decision: 'codex', skipped: [] }, candidates: [{ key: 'RS-3', kind: 'new', verdict: 'started', vendor: 'codex' }] }] });
  t('... and one the fallback order took new work past closes it, though none was held', moved.closures.slice(1), [{ provider: 'claude', from: 7 * 24 * HOUR, until: (7 * 24 + 2) * HOUR, kind: 'limit' }]);
  t('it says how far the records reach, and what they lack', [e.window, e.notes], [{ from: FROM, until: UNTIL, days: 14, covered_days: 14 }, ['outages_unrecorded', 'slots_now']]);
  t('... and where the pass log begins inside the window, only that much', make({ passes: passes.slice(1) }).window.covered_days, 12);
  t('no ticket key, session or attempt id is in it', /RS-|attempt"/.test(JSON.stringify(e)), false);
  const auto = e.comparators.find((c) => c.policy === 'auto_router');
  t('Auto Model Router is recorded with its version, licence and what it cannot do here', [auto.version, auto.licence, auto.unsupported.length > 0], ['0.5.1 at 80a09591', 'MIT', true]);
  t('a Fable baseline and one that is no route are refused', [{ ...FIXED, opus: 'claude/claude-fable-5-2@claude-code:high' }, { ...FIXED, kimi: 'kimi' }].map((fixed) => /Fable route|needs a route id/.test(throws(() => make({ fixed })))), [true, true]);
  const out = join(scratch('mrp-out-'), 'pilot');
  const path = writeEvidence(out, e), bytes = readFileSync(path, 'utf8');
  t('evidence already frozen is never replaced', [/already holds frozen evidence/.test(throws(() => writeEvidence(out, make({ slots: 1 })))), readFileSync(path, 'utf8') === bytes], [true, true]);
}

// ---- both commands, over records on disk ---------------------------------------------------------
{
  const HOME = scratch('mrp-home-'), usage = join(HOME, 'usage'), state = join(HOME, '.desk-autopilot', 'acme__app'), repo = join(HOME, 'app');
  const queue = join(HOME, 'deskhome', 'repos', 'acme__app', 'queue.json');
  for (const d of [usage, join(state, 'workers'), join(HOME, 'costs'), repo, dirname(queue)]) mkdirSync(d, { recursive: true });
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'git@github.com:acme/app.git']]) spawnSync('git', args, { cwd: repo });
  const env = { ...process.env, HOME, DESK_HOME: join(HOME, 'deskhome'), DESK_CONFIG_ROOT: join(HOME, 'config'), DESK_MACHINE: join(HOME, 'machine.md'), DESK_USAGE_DIR: usage, DESK_COST_DIR: join(HOME, 'costs'),
    DESK_MERGE_LOG: join(HOME, 'merges.jsonl'), DESK_BILLING: join(HOME, 'billing.md'), DESK_GH_REPO: 'acme/app' };
  // A worker's own session names its batch and state folder, which would stand in for this fixture's.
  for (const k of ['DESK_AUTOPILOT_STATE', 'DESK_QUEUE', 'DESK_BATCH', 'DESK_REPO_DIR', 'DESK_CONFIG']) delete env[k];
  const HELD = { state: 'parked', park: { kind: 'question', question: 'its result is not verified' } }, queued = JSON.stringify({ tickets: { 'APP-2': HELD } });
  writeFileSync(queue, queued);
  const began = Date.now() - 24 * HOUR, iso = (x) => new Date(x).toISOString();
  const a = launchAttempt(state, { key: 'APP-1' }, { kind: 'fresh', configured: 'opus', drawn: 'opus', now: () => began });
  a.end('spawned', { session: 's1' });
  appendFileSync(join(state, 'workers', 'APP-1.runs.jsonl'), `${JSON.stringify({ ticket: 'APP-1', session: 's1', at: iso(began) })}\n`);
  writeStopRow(join(state, 'workers', 'APP-1.exit.json'), 's1', { class: 'done', at: iso(began + HOUR) });
  writeFileSync(join(HOME, 'costs', 'usage.jsonl'), `${JSON.stringify({ v: 1, id: 'l1', repo: 'acme__app', batch: null, ticket: 'APP-1', session: 's1', run: 's1', attempt: a.attempt, runner: 'claude', login: 'plan', model: 'claude-opus-5-5',
    actual_model: 'claude-opus-5-5', effort: 'high', started_at: iso(began), ended_at: iso(began + HOUR), at: iso(began + HOUR), ms: HOUR, usd: 3.1734, start: 'fresh', start_stage: '0' })}\n`);
  writeFileSync(env.DESK_MERGE_LOG, `${JSON.stringify({ at: iso(began + 2 * HOUR), repo: 'acme/app', pr: '7', sha: 'c'.repeat(40), by: 'merger', event: 'merged', ticket: 'APP-1' })}\n`);
  writeFileSync(join(state, 'pass-decisions.jsonl'), `${JSON.stringify({ at: iso(began - HOUR), candidates: [{ key: 'APP-1', verdict: 'held' }] })}\n`);
  const store = auditFile('acme__app', usage);
  mkdirSync(dirname(store), { recursive: true });
  writeFileSync(store, `${JSON.stringify({ v: 1, at: iso(began), attempt: a.attempt, ticket: 'APP-1', status: 'observed', decision })}\n`);
  const run = (script, ...args) => spawnSync(process.execPath, [join(BIN, script), ...args], { cwd: repo, env, encoding: 'utf8' });
  const out = join(HOME, 'pilot'), file = join(out, 'replay.json');
  const froze = run('model-router-trial.mjs', 'freeze', '--out', out, '--opus', OPUS, '--kimi', KIMI);
  t('freeze writes the evidence of this repo\'s records', [froze.status, froze.stderr, existsSync(file)], [0, '', true]);
  const [c] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).cases : [{}];
  t('... the ticket as its ledger, merge, pass and shadow records have it', [c.ran, c.accepted, c.first_time, c.usd, (c.start - c.ready) / MIN, c.picks?.jev?.route], [OPUS, true, true, 3.1734, 60, CODEX]);
  t('... and what it cost is in the file alone, not in what the command prints', [readFileSync(file, 'utf8'), froze.stdout, froze.stderr].map((s) => s.includes('3.1734')), [true, false, false]);
  t('... and will not freeze over it', [run('model-router-trial.mjs', 'freeze', '--out', out, '--opus', OPUS, '--kimi', KIMI)].map((r) => [r.status, /already holds frozen evidence/.test(r.stderr)]), [[2, true]]);
  const report = run('model-router-report.mjs', '--replay', file);
  t('the report prints the cohort and its limits', [report.status, /^Frozen policy replay/.test(report.stdout), /Cohort unknown unknown: 1 ticket/.test(report.stdout), /auto_router: not_comparable/.test(report.stdout)], [0, true, true, true]);
  const json = run('model-router-report.mjs', '--replay', file, '--json');
  t('--json carries the same verdicts', json.status === 0 && JSON.parse(json.stdout).cohorts[0].policies.kimi.verdict, 'not_comparable');
  // Rolled back is the evidence set aside: the report has nothing to say, and the queue a start reads never knew of it.
  renameSync(file, `${file}.aside`);
  const gone = run('model-router-report.mjs', '--replay', file);
  t('rollback: with the evidence set aside there is no report, and the unverified ticket is still held as it was', [gone.status, gone.stdout, readFileSync(queue, 'utf8') === queued, JSON.parse(readFileSync(queue, 'utf8')).tickets['APP-2']], [1, '', true, HELD]);
  writeFileSync(join(HOME, 'garbled.json'), '{"v": 1, ');
  t('evidence that is not JSON is inconclusive, and a missing file an error', [run('model-router-report.mjs', '--replay', join(HOME, 'garbled.json')), run('model-router-report.mjs', '--replay', join(HOME, 'none.json'))].map((r) => [r.status, /verdict: inconclusive/.test(r.stdout)]), [[0, true], [1, false]]);
  t('a replay is reported alone, not beside a plan', run('model-router-report.mjs', '--replay', file, '--plan', file, '--results', file).status, 2);
  t('freeze needs both fixed routes', /needs --kimi/.test(throws(() => parseArgs(['freeze', '--out', 'x', '--opus', OPUS]))), true);
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
