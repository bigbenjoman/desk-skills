// suite: model router forecasts (simple estimates and a CPU predictor against later tickets and held-out repos)
// layer: L2
// covers: desk/bin/model-router-forecast.mjs desk/bin/model-router-report.mjs desk/bin/model-router-classify.mjs desk/bin/model-router-replay.mjs
// Made-up tickets only, in the evidence's frozen shape. In the first set the number of planned files decides which of two
// routes passes, which the simple estimates cannot see and a predictor can. Fake predictors stand in where a test needs
// one that is wrong, or must never be trained.
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA, notKnownAtLaunch } from '../desk/bin/model-router-classify.mjs';
import { checkForecast, forecastReport as fullReport, renderForecast, simpleEstimates, splitRows } from '../desk/bin/model-router-forecast.mjs';
import { digestOf } from '../desk/bin/model-router-replay.mjs';
import { scratch } from './scratch.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'model-router-report.mjs');
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
// The command below draws in full; a check of what a report says needs far fewer.
const forecastReport = (e, opts = {}) => fullReport(e, { draws: 200, ...opts });

const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const KIMI = 'opencode-go/kimi-k3.1-pro@claude-code:high';
const HOUR = 3_600_000;
const FROM = 10_000 * HOUR;

// ---- evidence ------------------------------------------------------------------------------------
const features = (over = {}) => ({ issue_type: 'story', size_band: 'M', planned_files: '1', coverage: 'some', open_questions: '0', ...over });
const row = (i, launched, over = {}) => ({ id: `c${i}`, repo: 'r1', route: OPUS, launched, observed: launched, settled: launched + 5 * HOUR, features: features(over.features),
  accepted: true, elapsed_ms: 2 * HOUR, tokens: 1e6, usd: 20, share: 0.1, ...over, ...(over.features ? { features: features(over.features) } : {}) });
// Two routes and few or many planned files in turn, with one ticket in five going against the rule that Opus passes the
// big ones and Kimi the small.
const mixed = (first, n, start, over = {}) => Array.from({ length: n }, (_, k) => {
  const big = k % 2 === 1, route = k % 4 < 2 ? OPUS : KIMI, usual = big === (route === OPUS);
  return row(first + k, start + k * HOUR, { route, features: { planned_files: big ? '3+' : '1' }, accepted: k % 20 < 2 || k % 20 === 10 || k % 20 === 11 ? !usual : usual, ...over });
});
const THRESHOLDS = { min_cohort: 20, min_each: 5, min_holdout: 20, throughput_min_ratio: 1, calibration_max: 0.25, psi_max: 0.25 };
const economics = (prices = { [OPUS]: 1, [KIMI]: 1 }, over = {}) => ({ value_of_time_gbp_per_hour: 10, allowance_rate: 0.5, allowance: { read: FROM, prices }, ...over });
const freeze = (body) => ({ ...body, digest: digestOf(body) });
const evidence = ({ rows, thresholds = {}, ...over }) => freeze({ v: 1, seed: 1900, fx: { gbp: 0.8, as_of: '2026-12-01' }, economics: economics(),
  features: ['planned_files'], holdout: { from: FROM, repos: ['r2'] }, thresholds: { ...THRESHOLDS, ...thresholds }, rows, ...over });
const past = mixed(1, 200, 0), later = mixed(201, 80, FROM), away = mixed(301, 80, FROM, { repo: 'r2' });
const rows = [...past, ...later, ...away];
const whole = evidence({ rows });
// A predictor that must never be reached.
const untouchable = { name: 'fake', version: '0', fit() { throw new Error('trained'); } };
const always = (f) => ({ name: 'fake', version: '0', fit: () => () => ({ elapsed_ms: 2 * HOUR, tokens: 1e6, usd: 20, share: 0.1, ...f }) });

// ---- AC1: both holdouts, against the simple estimates --------------------------------------------
{
  t('the made-up evidence is valid', checkForecast(whole), null);
  const r = forecastReport(whole);
  t('AC1 tickets are held out by time and by repo', r.counts, { train: 200, time: 80, repo: 80, held: 0, left_out: 0 });
  for (const h of ['time', 'repo']) {
    const { errors, throughput } = r.holdouts[h];
    t(`AC1 ${h}: calibration error of both, with an interval of the difference`, [errors.calibration.simple < 0.05, errors.calibration.predictor < 0.05, errors.calibration.interval.length], [true, true, 2]);
    t(`AC1 ${h}: the predictor tells the tickets apart`, [errors.brier.interval[1] < 0, errors.log_loss.interval[1] < 0], [true, true]);
    t(`AC1 ${h}: verified throughput of both picks, the predictor's higher by the whole interval`, [throughput.simple.value, throughput.predictor.value > 0.3, throughput.interval[0] > 1], [0.25, true, true]);
    t(`AC1 ${h}: time, tokens, cost and allowance are compared too`, ['hours', 'tokens', 'usd', 'allowance'].map((k) => [errors[k].simple, Math.abs(errors[k].predictor) < 1e-9]), Array(4).fill([0, true]));
  }
  t('the report repeats for the same evidence', JSON.stringify(forecastReport(whole)) === JSON.stringify(r), true);
  const two = forecastReport(evidence({ rows, features: ['coverage', 'planned_files'] })).predictor.contributions;
  t('it says how much of the chance each feature taught it, by route', two, { [OPUS]: { coverage: 0, planned_files: 1 }, [KIMI]: { coverage: 0, planned_files: 1 } });
  t('it names the predictor, its version and what it learnt from', renderForecast(r).filter((l) => /predictor: /.test(l)), ['  predictor: boosted one-split trees 1 on route, planned_files: trained for this report only']);
}
{
  // Finished tickets only count as prior evidence once they had finished.
  const late = row(900, FROM - HOUR, { accepted: false }), early = row(901, FROM - 9 * HOUR, { repo: 'r2' });
  const split = splitRows({ rows: [...rows, late, early], holdout: { from: FROM, repos: ['r2'] } });
  t('AC1 a ticket still running as the holdout begins, or a held-out repo\'s from before it, is on neither side', split.left_out.map((r) => r.id), ['c900', 'c901']);
  const f = simpleEstimates(Array.from({ length: 20 }, (_, i) => row(i, 0, { accepted: i < 15, elapsed_ms: (i + 1) * HOUR, usd: i })), 20);
  t('the simple estimate is the cohort\'s share accepted and its medians', f(row(1, 0), OPUS), { chance: 0.75, elapsed_ms: 10.5 * HOUR, tokens: 1e6, usd: 9.5, share: 0.1, tickets: 20 });
  t('... and there is none for a cohort with too few', [f(row(1, 0), KIMI), f(row(1, 0, { features: { size_band: 'S' } }), OPUS)], [null, null]);
}

{
  // Both routes pass half the time. For an accepted ticket Opus costs (its price x $40 x 0.8 + £10 x 1 hour) / 0.5, and
  // Kimi (its price x $5 x 0.8 + £10 x 2 hours) / 0.5: £84 to £48 with both plans running low, £20 to £48 with Opus's free.
  const priced = rows.map((r) => ({ ...r, ...(r.route === OPUS ? { usd: 40, elapsed_ms: HOUR, share: 0.01 } : { usd: 5, elapsed_ms: 2 * HOUR, share: 0.002 }) }));
  const order = (prices) => forecastReport(evidence({ rows: priced, features: ['rework'], economics: economics(prices, { allowance_rate: 1 }) })).cohorts[0].simple.ranking;
  t('routes are ranked by how scarce each plan\'s allowance is, not by how much of it a ticket uses', [order({ [OPUS]: 1, [KIMI]: 1 }), order({ [OPUS]: 0, [KIMI]: 1 })], [[KIMI, OPUS], [OPUS, KIMI]]);
  const unread = forecastReport(evidence({ rows, economics: economics({ [OPUS]: 1 }) }), { predictor: untouchable });
  t('a plan whose allowance price was not read defers training, and its route is not ranked', [unread.verdict, unread.why, unread.cohorts[0].simple.ranking], ['deferred', [`route ${KIMI}: no price of its plan's allowance was read`], [OPUS]]);
  t('a price read after the holdout began is refused', checkForecast(evidence({ rows, economics: economics(undefined, { allowance: { read: FROM + 1, prices: {} } }) })), 'allowance prices');
}

// ---- AC2: a leak is rejected, a sparse cohort waits -----------------------------------------------
{
  t('AC2 only what triage recorded is known at launch', [notKnownAtLaunch(Object.keys(SCHEMA)), notKnownAtLaunch(['size_band', 'elapsed_ms', 'constructor'])], [[], ['elapsed_ms', 'constructor']]);
  const asked = forecastReport(evidence({ rows, features: ['planned_files', 'rework'] }), { predictor: untouchable });
  t('AC2 a feature from after launch is rejected before any training', [asked.verdict, asked.why, asked.predictor.trained], ['rejected', ['leak: rework is not known before launch'], false]);
  t('AC2 ... and the simple estimates stay', [asked.in_use, asked.cohorts[0].simple.ranking.length], ['simple_estimates', 2]);
  const with0 = (over) => forecastReport(evidence({ rows: [{ ...rows[0], ...over }, ...rows.slice(1)] }), { predictor: untouchable });
  const carried = with0({ features: { ...rows[0].features, review_rounds: 2 } });
  t('AC2 a ticket that carries one is rejected, asked for or not', [carried.verdict, carried.why, carried.in_use], ['rejected', ['leak: c1 carries review_rounds'], null]);
  t('AC2 so is one whose features were read after it launched', with0({ observed: rows[0].launched + 1 }).why, ['leak: c1 its features were read after it launched']);

  const sparse = forecastReport(evidence({ rows: [...rows, ...Array.from({ length: 19 }, (_, i) => row(500 + i, i * HOUR, { features: { size_band: 'S' }, accepted: i % 2 === 0 }))] }), { predictor: untouchable });
  t('AC2 one sparse cohort defers training, and is named', [sparse.verdict, sparse.why, sparse.predictor.trained], ['deferred', [`cohort ${OPUS} story S: 19 of the 20 earlier tickets it needs`], false]);
  t('AC2 ... it has no simple estimate either, and the full one keeps its own', sparse.cohorts.map((c) => [c.size, c.simple.ranking.length]), [['M', 2], ['S', 0]]);
  const fresh = forecastReport(evidence({ rows: [...rows, row(600, FROM + HOUR, { features: { issue_type: 'bug' } })] }), { predictor: untouchable });
  t('AC2 a cohort first seen in the holdout defers it too', fresh.why, [`cohort ${OPUS} bug M: 0 of the 20 earlier tickets it needs`]);
  const easy = forecastReport(evidence({ rows: rows.map((r) => (r.route === KIMI ? { ...r, accepted: true } : r)) }), { predictor: untouchable });
  t('AC2 a route that never failed has nothing to learn from', easy.why, [`route ${KIMI}: 100 accepted and 0 not, of the 5 of each it needs`]);
  const unpriced = forecastReport(evidence({ rows: [{ ...rows[0], usd: null }, ...rows.slice(1)] }), { predictor: untouchable });
  t('AC2 a cost nobody recorded defers it, and is never filled in', [unpriced.why, unpriced.cohorts[0].simple.estimates[OPUS].usd, unpriced.cohorts[0].simple.ranking], [['1 finished ticket(s) have a time, token count, cost or allowance nobody recorded'], null, [KIMI]]);
  t('AC2 so does a small holdout', forecastReport(evidence({ rows: [...past, ...later, ...away.slice(0, 19)] }), { predictor: untouchable }).why, ['repo holdout: 19 of the 20 finished tickets it needs']);
  t('AC2 no evidence at all is deferred, with nothing in use', [forecastReport(evidence({ rows: [] })).verdict, forecastReport(evidence({ rows: [] })).in_use], ['deferred', null]);
  t('AC2 a plan cannot set the minimums below the floor', ['min_cohort', 'min_holdout', 'min_each'].map((k) => checkForecast(evidence({ rows, thresholds: { [k]: 4 } }))), Array(3).fill('thresholds'));
}

// ---- AC3: drift or no gain keeps the simple estimates ----------------------------------------------
{
  const plain = forecastReport(whole);
  const bases = (r) => [r.in_use, r.promoted, JSON.stringify(r.cohorts) === JSON.stringify(plain.cohorts)];
  const KEPT = ['simple_estimates', false, true];
  // Both are well calibrated on the first set: the simple estimates are right on average, so no gain is shown.
  t('AC3 a predictor no better calibrated is not promoted, though it picks better', [plain.verdict, plain.why.every((w) => /^no measured gain: its calibration error/.test(w))], ['baseline_kept', true]);
  t('AC3 ... and the simple estimates are what is in use', bases(plain), KEPT);

  // Later tickets are mostly small, so the past share accepted no longer holds for either route.
  const shifted = (its) => its.filter((r, i) => r.features.planned_files === '1' || i % 16 === 1 || i % 16 === 3);
  // 200 in each holdout: with 100, the interval of the gain in calibration reaches zero.
  const moved = evidence({ rows: [...past, ...shifted(mixed(201, 320, FROM)), ...shifted(mixed(601, 320, FROM, { repo: 'r2' }))] });
  const drift = forecastReport(moved);
  t('AC3 inputs that drifted keep the simple estimates', [drift.verdict, drift.why.some((w) => /^drift: planned_files in the time holdout moved by/.test(w)), ...bases(drift)], ['baseline_kept', true, ...KEPT]);

  const wrong = forecastReport(whole, { predictor: always({ chance: 0.95 }) });
  t('AC3 a predictor that lost its calibration is named', [wrong.verdict, wrong.why.some((w) => /^calibration lost: off by 0\.4/.test(w)), ...bases(wrong)], ['baseline_kept', true, ...KEPT]);
  const slow = forecastReport(whole, { predictor: always({ chance: 0.5, elapsed_ms: 9 * HOUR }) });
  t('AC3 worse on time by the whole interval is no gain', slow.why.some((w) => /its error in worker hours on the time holdout may be worse, by up to 7\.000/.test(w)), true);
  // Tickets cost $10 or $30: against the $20 median, $22 is $2 further from one and $2 nearer the other, so no worse on average.
  const uneven = forecastReport(evidence({ rows: rows.map((r, i) => ({ ...r, usd: Math.floor(i / 4) % 2 ? 30 : 10 })) }), { predictor: always({ chance: 0.5, usd: 22 }) });
  const { interval } = uneven.holdouts.time.errors.usd;
  t('AC3 an interval that leaves room for it to be worse on cost is no gain either', [interval[0] < 0, interval[1] > 0, uneven.why.some((w) => /its error in dollars at API prices on the time holdout may be worse/.test(w))], [true, true, true]);

  // The same shift, under a limit on drift that allows it: the best there is, and still nothing is promoted.
  const best = forecastReport(evidence({ ...moved, digest: undefined, thresholds: { ...THRESHOLDS, psi_max: 5 } }));
  t('AC3 better on both holdouts is only eligible for a trial a person approves', [best.verdict, best.why, ...bases(best)],
    ['eligible_for_confirmation', ['better than the simple estimates on both holdouts: eligible only for a paired trial a person approves'], ...KEPT]);
  t('AC3 the report says what is in use under every verdict', [plain, drift, best].map((r) => /In use: the simple estimates\. Nothing is promoted/.test(renderForecast(r).at(-1))), [true, true, true]);
}

// ---- what is refused, and what stays held --------------------------------------------------------
{
  const bad = (over) => checkForecast(freeze({ ...whole, digest: undefined, ...over }));
  t('evidence changed after it was frozen is refused', forecastReport({ ...whole, seed: 2 }).why, ['the evidence is invalid: digest']);
  t('a Fable route, a repo\'s name, a ticket key and an unknown band are refused', [{ route: 'claude/claude-fable-5-2@claude-code:high' }, { repo: 'acme/app' }, { ticket: 'RS-1' }, { features: { size_band: 'XL' } }].map((o) => bad({ rows: [row(1, 0, o)] })), Array(4).fill('rows'));
  t('one ticket cannot be in it twice', bad({ rows: [rows[0], rows[0]] }), 'rows');
  t('no evidence is refused, with no crash', [null, [], {}].map((x) => forecastReport(x).verdict), Array(3).fill('invalid'));

  const open = { settled: null, accepted: null, elapsed_ms: null, tokens: null, usd: null, share: null };
  t('an unfinished ticket cannot carry a result', bad({ rows: [row(1, 0, { ...open, accepted: true })] }), 'rows');
  const held = [row(700, HOUR, open), row(701, FROM + HOUR, open)];
  const withHeld = forecastReport(evidence({ rows: [...rows, ...held] })), without = forecastReport(whole);
  t('unverified work is listed as held, and is in no figure', [withHeld.held, JSON.stringify([withHeld.cohorts, withHeld.holdouts]) === JSON.stringify([without.cohorts, without.holdouts])], [['c700', 'c701'], true]);
  const back = ['deferred', 'rejected'].map((verdict) => forecastReport(verdict === 'deferred' ? evidence({ rows: [...past, ...held] }) : evidence({ rows: [...rows, ...held], features: ['rework'] }), { predictor: untouchable }));
  t('rollback: with no predictor the same estimates stand, and the unverified work is still held', back.map((r) => [r.verdict, r.in_use, r.held, JSON.stringify(r.cohorts) === JSON.stringify(without.cohorts)]),
    ['deferred', 'rejected'].map((v) => [v, 'simple_estimates', ['c700', 'c701'], true]));
}

// ---- the command ---------------------------------------------------------------------------------
{
  const S = scratch('mrf-'), file = join(S, 'forecast.json');
  const text = JSON.stringify(evidence({ rows, features: ['usd'] }));
  writeFileSync(file, text);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, DESK_USAGE_DIR: S } });
  const said = run('--forecast', file);
  t('the command prints the refusal and what stays in use', [said.status, /verdict: rejected\n {4}leak: usd is not known before launch\n {2}In use: the simple estimates/.test(said.stdout)], [0, true]);
  t('... and leaves the evidence as it was', readFileSync(file, 'utf8') === text, true);
  writeFileSync(file, JSON.stringify(whole));
  const json = run('--forecast', file, '--json');
  t('--json carries the same verdict from a full run', json.status === 0 && [JSON.parse(json.stdout).verdict, JSON.parse(json.stdout).promoted], ['baseline_kept', false]);
  t('it is reported alone, not beside a replay', run('--forecast', file, '--replay', file).status, 2);
  writeFileSync(join(S, 'garbled.json'), '{"v": 1, ');
  t('evidence that is not JSON is invalid, not a crash', [run('--forecast', join(S, 'garbled.json'))].map((r) => [r.status, /verdict: invalid/.test(r.stdout)]), [[0, true]]);
  renameSync(file, `${file}.aside`);
  t('with the evidence set aside there is no report', [run('--forecast', file)].map((r) => [r.status, r.stdout]), [[1, '']]);
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
