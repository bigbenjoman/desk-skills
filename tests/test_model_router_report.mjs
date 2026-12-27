// suite: model router evidence report (shadow agreement and paired sandbox evidence)
// layer: L2
// covers: desk/bin/model-router-report.mjs desk/bin/model-router-observe.mjs
// Deterministic fixtures only: shadow rows in auditJoin's shape (an A/B/A fallback, historical gaps,
// reused, skipped and low-confidence assessments) and frozen plans with paired results (failed attempts
// and retries, repeated records, incomplete review and cost, substitutions, tuning cases, selection
// reversals, digest faults and an underpowered positive result). The CLI reads a fixture plan and
// results in the format trial preparation writes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ticketOutcomes } from '../desk/bin/model-router-evidence.mjs';
import { pairedInterval, pairedReport, planDigest, readResults, renderPaired, renderShadow, selectedAttempts, shadowSummary } from '../desk/bin/model-router-report.mjs';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'desk', 'bin', 'model-router-report.mjs');
const FX = join(HERE, 'fixtures', 'model-router-report');
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const SONNET = 'claude/claude-sonnet-5-5@claude-code:medium';

// ---- shadow records -----------------------------------------------------------------------------
const row = ({ attempt, ticket = 'RS-1', tier = 'M', configured = 'default', drawn = 'default', effective = 'claude-opus-5-5', observation = 'observed',
  skip = null, assessment = { status: 'assessed' }, control = OPUS, jev = { status: 'recommended', route: SONNET, reason: 'rule' }, projection = { known: 5, of: 5 },
  launch_fallback = 'none' }) => ({
  attempt, ticket, tier, routes: { configured, drawn, preflight: drawn, effective }, launch_fallback, projection, observation, skip,
  assessment: observation === 'observed' ? assessment : null,
  recommendations: observation === 'observed' ? { fallback: OPUS, control: { route: control, reason: 'order' }, jev, diverges: null } : null,
});
{
  const rows = [
    // A/B/A: configured A, drawn B, the preflight fell back to A, and A ran.
    row({ attempt: 'aba', configured: 'claude-opus-5-5', drawn: 'claude-sonnet-5-5', effective: 'claude-opus-5-5', launch_fallback: 'model_rejected' }),
    // A historical gap: nothing confirmed what ran, and the ticket has no recorded outcome.
    row({ attempt: 'gap', ticket: 'RS-9', drawn: 'unknown', effective: 'unobserved', tier: 'S', projection: { known: 3, of: 5 } }),
    // A drawn default runs the fallback; a reused assessment below the threshold falls back to it.
    row({ attempt: 'low', ticket: 'RS-2', assessment: { status: 'assessed', cached: true }, jev: { status: 'fallback', route: OPUS, reason: 'below_threshold' } }),
    row({ attempt: 'skip', assessment: { status: 'skipped', reason: 'approval_absent' }, jev: { status: 'skipped', reason: 'disclosure_denied' }, projection: { known: 0, of: 5 }, tier: 'unknown' }),
    row({ attempt: 'restart', observation: 'skipped', skip: 'not_fresh_local' }),
  ];
  const s = shadowSummary(rows, { selected: new Set(['aba']), outcomes: new Map([['RS-1', 'merged'], ['RS-2', 'not_merged']]) });
  t('AC1 observations and skips are counted', [s.starts, s.observation, s.skips], [5, { observed: 4, skipped: 1 }, { not_fresh_local: 1 }]);
  t('AC1 Jev/control agreement counts', s.agreement, { agree: 1, disagree: 2, jev_skipped: 1, no_route: 0 });
  t('AC1 A/B/A: control matches the effective route but not the drawn one, Jev the drawn but not the effective',
    [s.versus.control, s.versus.jev],
    [{ drawn: { match: 2, differ: 1, unknown: 1 }, effective: { match: 3, differ: 0, unknown: 0, unobserved: 1 } },
      { drawn: { match: 2, differ: 0, unknown: 1 }, effective: { match: 1, differ: 1, unknown: 0, unobserved: 1 } }]);
  t('AC1 a drawn default is compared as the start\'s fallback route', shadowSummary([rows[2]]).versus.jev.drawn, { match: 1, differ: 0, unknown: 0 });
  t('AC1 a confirmed init whose model could not be read is unknown, not a differing route',
    shadowSummary([row({ attempt: 'unk', effective: 'unknown' })]).versus.control.effective, { match: 0, differ: 0, unknown: 1, unobserved: 0 });
  t('AC8 counts by workload tier: incomplete projections, reused, low confidence, policy and launch fallbacks',
    s.tiers.M, { starts: 3, observed: 2, projection_incomplete: 0, assessment: { assessed: 2 }, reused: 1, low_confidence: 1, policy_fallback: 1, launch_fallback: 1 });
  t('AC8 ... a launch fallback is one that fell back, as { from, reason } or an older line\'s code, never none or unknown',
    shadowSummary(['none', 'unknown', { from: 'claude', reason: 'usage_limit' }, 'model_rejected'].map((f, i) => row({ attempt: `f${i}`, launch_fallback: f }))).tiers.M.launch_fallback, 2);
  t('AC8 ... a skipped assessment and a missing projection in their own tiers', [s.tiers.unknown.assessment, s.tiers.unknown.projection_incomplete, s.tiers.S.projection_incomplete], [{ skipped: 1 }, 1, 1]);
  t('AC8 disagreement and selection by assessment status', s.by_assessment, { assessed: { observed: 3, disagree: 2, selected: 1 }, skipped: { observed: 1, disagree: 0, selected: 0 } });
  t('AC8 ... and by projection completeness', s.by_projection, { complete: { observed: 2, disagree: 1, selected: 1 }, partial: { observed: 1, disagree: 1, selected: 0 }, none: { observed: 1, disagree: 0, selected: 0 } });
  t('AC5 historical merge outcomes by agreement, an unrecorded ticket unknown', s.historical,
    { disagree: { merged: 1, not_merged: 0, unknown: 1 }, agree: { merged: 0, not_merged: 1, unknown: 0 }, jev_skipped: { merged: 1, not_merged: 0, unknown: 0 } });
  const text = renderShadow(s).join('\n');
  t('AC1/AC5 the rendering says unrun recommendations are unobserved and merges are not sandbox acceptance',
    [/did not run has no observed outcome/.test(text), /not sandbox acceptance/.test(text)], [true, true]);
  // A ticket still in flight has no historical outcome yet; one whose PR closed unmerged has.
  const q = { tickets: { 'RS-1': { key: 'RS-1', merged_at: '2026-12-01T00:00:00Z' }, 'RS-3': { key: 'RS-3', state: 'running' },
    'RS-4': { key: 'RS-4', state: 'done', result: { pr: 5 }, pr_status: { pr: 5, state: 'CLOSED' } },
    // Closed by the pass only to restart its CI, and owed a reopen: still in flight.
    'RS-5': { key: 'RS-5', state: 'done', result: { pr: 6 }, pr_status: { pr: 6, state: 'CLOSED' }, reopening: 6 } } };
  t('AC5 historical outcomes: merged, closed unmerged, and in flight (a reopen owed included) unknown', [...ticketOutcomes(q)], [['RS-1', 'merged'], ['RS-4', 'not_merged']]);
}

// ---- paired evidence ----------------------------------------------------------------------------
const IN = { control: 'c0c0c0c0c0c0c0c0', jev: 'e7e7e7e7e7e7e7e7' };
const kase = (id, over = {}) => ({ id, tier: 'M', eligible: true, selected: true, set: 'held_out', source: { attempt: `sh-${id}` }, routes: { control: OPUS, jev: SONNET }, inputs: IN, ...over });
const freeze = (p) => ({ ...p, digest: planDigest(p) });
const mkPlan = ({ cases = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'].map((id) => kase(id)), thresholds = {}, ...over } = {}) => freeze({
  v: 1, seed: 7, rubric: 'bench-rubric', shared_cost: 'split',
  thresholds: { min_pairs: 5, cost_coverage_min: 1, acceptance_min_diff: -0.1, rework_max_diff: null, elapsed_max_diff_ms: null, cost_max_diff_usd: 1, ...thresholds },
  cases, ...over,
});
let seq = 0;
const rec = (plan, kc, arm, phase, over = {}) => ({
  v: 1, plan_digest: plan.digest, id: `r${seq++}`, case: kc, arm, attempt: 1, phase,
  requested_route: arm === 'control' ? OPUS : SONNET, observed_route: arm === 'control' ? OPUS : SONNET,
  input_digest: arm === 'shared' ? null : IN[arm], status: 'completed', accepted: null, rubric: 'bench-rubric', rework: null, elapsed_ms: 100,
  cost: { incremental_usd: 1, subscription_usd: 0.5 }, ...over,
});
// Six cases: control accepted on three, Jev on all six. Jev's c1 build failed once and was retried, and
// its retry's record was written twice.
const goodRecords = (plan, cases = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5']) => cases.flatMap((c, i) => {
  const out = [
    rec(plan, c, 'control', 'build', { accepted: i < 3 }),
    rec(plan, c, 'control', 'review', { rework: 1, cost: { incremental_usd: 0, subscription_usd: 0 }, elapsed_ms: 10 }),
    rec(plan, c, 'jev', 'classifier', { cost: { incremental_usd: 0.01, subscription_usd: 0 }, elapsed_ms: 1 }),
    rec(plan, c, 'jev', 'review', { rework: 0, cost: { incremental_usd: 0, subscription_usd: 0 }, elapsed_ms: 10 }),
    rec(plan, c, 'shared', 'preflight', { cost: { incremental_usd: 0.2, subscription_usd: 0 }, elapsed_ms: 5 }),
  ];
  if (c === 'c1') {
    const retry = rec(plan, c, 'jev', 'build', { attempt: 2, accepted: true });
    out.push(rec(plan, c, 'jev', 'build', { status: 'failed', accepted: null, cost: { incremental_usd: 0.5, subscription_usd: 0 }, elapsed_ms: 50 }), retry, { ...retry });
  } else out.push(rec(plan, c, 'jev', 'build', { accepted: true }));
  return out;
});
const R = (records, unreadable = 0) => ({ records, unreadable });
const close = (a, b) => Math.abs(a - b) < 1e-9;

{
  const plan = mkPlan();
  const r = pairedReport(plan, R(goodRecords(plan)));
  t('AC6 valid evidence that meets every threshold is eligible only for a separate confirmation', [r.verdict, r.why], ['eligible_for_confirmation', ['every threshold met: eligible only for a separate confirmation']]);
  t('AC4 counts by tier, per arm', r.counts.M, { eligible: 6, selected: 6, tuning_excluded: 0, confirmation: 6, pairs: 6,
    control: { attempted: 6, completed: 6, scored: 6, missing: 0 }, jev: { attempted: 6, completed: 6, scored: 6, missing: 0 } });
  t('AC2 a repeated retry record is counted once', r.duplicates, 1);
  t('AC2 accepted cases count once per arm', [r.cost.control.accepted, r.cost.jev.accepted], [3, 6]);
  // Control: 6 builds at 1 plus half of each 0.2 shared cost. Jev: the same, plus 6 classifier calls at
  // 0.01 and the failed attempt's 0.5.
  t('AC2 the numerator holds classifier, failed and retried attempts, and shared costs once, split as the plan says',
    [close(r.cost.control.incremental.total, 6.6), close(r.cost.jev.incremental.total, 7.16), close(r.cost.jev.incremental.per_acceptance, 7.16 / 6)], [true, true, true]);
  t('AC3 incremental charges and subscription allocation are separate', [r.cost.control.subscription.total, r.cost.jev.subscription.total, r.cost.control.incremental.coverage], [3, 3, 1]);
  t('AC4 paired differences, Jev minus control', [r.assigned.acceptance.n, r.assigned.acceptance.mean, r.assigned.rework.mean, close(r.assigned.incremental_usd.mean, 0.56 / 6), close(r.assigned.elapsed_ms.mean, 56 / 6)],
    [6, 0.5, -1, true, true]);
  t('AC4 each difference carries a 95% interval', [r.assigned.acceptance.interval.level, r.assigned.acceptance.interval.low <= 0.5, r.assigned.acceptance.interval.high >= 0.5], [0.95, true, true]);
  t('AC4 the interval is repeatable for a seed', pairedReport(plan, R(goodRecords(plan))).assigned.acceptance, r.assigned.acceptance);
  const text = renderPaired(r).join('\n');
  t('AC5 paired results are labelled conditional on the selected disagreements', /conditional on the selected disagreements; not a fleet-wide effect/.test(text), true);

  const missed = pairedReport(mkPlan({ thresholds: { cost_max_diff_usd: 0.005 } }), R(goodRecords(mkPlan({ thresholds: { cost_max_diff_usd: 0.005 } }))));
  t('AC6 a valid threshold miss is no-go', [missed.verdict, /^incremental_usd: the interval's high end/.test(missed.why[0])], ['no_go', true]);

  const big = mkPlan({ thresholds: { min_pairs: 10 } });
  t('AC6 an underpowered positive result is inconclusive', [pairedReport(big, R(goodRecords(big))).verdict, pairedReport(big, R(goodRecords(big))).why], ['inconclusive', ['6 scored pair(s), below the plan\'s 10']]);
  const few = mkPlan({ thresholds: { min_pairs: 1 } });
  const fr = pairedReport(few, R(goodRecords(few, ['c0', 'c1', 'c2'])));
  t('AC4 below the minimum pair count the interval cannot be estimated, with the reason', [fr.assigned.acceptance.interval, fr.assigned.acceptance.why, fr.verdict], [null, 'fewer than 5 pairs', 'inconclusive']);
  t('AC4 ... and the unrun cases are missing', fr.counts.M.jev.missing, 3);
  t('AC7 an unrun case is not a matched-route case', fr.matched.cases, 3);

  // A shared preflight assigned to control, on a case that stopped before either arm started.
  const sc = mkPlan({ shared_cost: 'control' });
  const scr = pairedReport(sc, R([...goodRecords(sc, ['c0', 'c1', 'c2', 'c3', 'c4']), rec(sc, 'c5', 'shared', 'preflight', { cost: { incremental_usd: 0.2, subscription_usd: 0 } })]));
  t('AC2 a shared cost is counted once against its assigned arm, even where that arm never started',
    [close(scr.cost.control.incremental.total, 6.2), close(scr.cost.jev.incremental.total, 5.55), scr.counts.M.control.attempted], [true, true, 5]);
  t('AC4 ... but an arm that never ran adds no paired cost difference', [scr.assigned.incremental_usd.n, scr.assigned.subscription_usd.n], [5, 5]);

  // Five scored pairs that miss the cost threshold, beside five selected cases nobody ran: the unrun
  // cases add no zero-cost pairs to pull the difference under it.
  const ids = ['c0', 'c1', 'c2', 'c3', 'c4', 'u0', 'u1', 'u2', 'u3', 'u4'];
  const un = mkPlan({ cases: ids.map((id) => kase(id)), thresholds: { cost_max_diff_usd: 0.005 } });
  const ur = pairedReport(un, R(goodRecords(un, ids.slice(0, 5))));
  t('AC4/AC6 unrun cases add no cost pairs, and a threshold miss stays no-go', [ur.assigned.incremental_usd.n, ur.verdict], [5, 'no_go']);
}

{
  const plan = mkPlan();
  const { digest, ...noDigest } = plan;
  t('AC6 a plan with no digest is inconclusive', pairedReport(noDigest, R(goodRecords(plan))).why[0], 'plan digest missing');
  t('AC6 a plan changed after its digest is inconclusive', pairedReport({ ...plan, thresholds: { ...plan.thresholds, min_pairs: 1 } }, R(goodRecords(plan))).why[0], 'plan digest does not match the plan');
  const recs = goodRecords(plan);
  recs[0] = { ...recs[0], plan_digest: 'f'.repeat(64) };
  delete recs[1].plan_digest;
  recs[2] = { ...recs[2], input_digest: 'abababababababab' };
  delete recs[3].input_digest;
  t('AC6 records naming no plan digest, another plan\'s, no executed input digest or another input are each inconclusive', pairedReport(plan, R(recs)).why,
    ['1 record(s) name no plan digest', '1 record(s) name another plan\'s digest', '1 record(s) name no executed input digest', '1 record(s) ran inputs other than the plan\'s']);
  const bad = [...goodRecords(plan), rec(plan, 'c0', 'control', 'classifier')];
  t('AC6 invalid evidence (a classifier call on the control arm) is inconclusive', pairedReport(plan, R(bad)).why, ['1 invalid record(s)']);
  t('AC6 an unreadable results line is inconclusive', pairedReport(plan, R(goodRecords(plan), 1)).verdict, 'inconclusive');
  t('AC6 a plan that selects an ineligible case is invalid', pairedReport(mkPlan({ cases: [kase('c0', { eligible: false })] }), R([])).why, ['plan invalid: cases']);
  t('AC6 a plan naming no rubric is invalid', pairedReport(mkPlan({ rubric: '' }), R([])).why, ['plan invalid: rubric']);
  const scored = goodRecords(plan);
  const s0 = scored.findIndex((x) => typeof x.accepted === 'boolean');
  scored[s0] = { ...scored[s0], rubric: 'other-rubric' };
  t('AC6 a score from another rubric is inconclusive', pairedReport(plan, R(scored)).why, ['1 scored record(s) name no rubric or another than the plan\'s']);
}

{
  // A selection reversal: results for a case the frozen plan did not select.
  const cases = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'].map((id) => kase(id));
  const plan = mkPlan({ cases: [...cases, kase('x9', { selected: false })] });
  const r = pairedReport(plan, R([...goodRecords(plan), rec(plan, 'x9', 'jev', 'build', { accepted: true })]));
  t('AC6 results for a case the plan did not select make it inconclusive', [r.verdict, r.why], ['inconclusive', ['records for 1 case(s) the plan did not select: x9']]);
  t('AC4 an eligible, unselected case is counted as eligible only', [r.counts.M.eligible, r.counts.M.selected], [7, 6]);
}

{
  // A reused tuning case and substituted routes.
  const plan = mkPlan({ cases: [...['c0', 'c1', 'c2', 'c3', 'c4', 'c5'].map((id) => kase(id)), kase('t1', { set: 'tuning', tier: 'S' })] });
  const recs = goodRecords(plan, ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 't1']);
  const i = recs.findIndex((x) => x.case === 'c2' && x.arm === 'control' && x.phase === 'build');
  recs[i] = { ...recs[i], observed_route: SONNET };
  const j = recs.findIndex((x) => x.case === 'c3' && x.arm === 'jev' && x.phase === 'build');
  recs[j] = { ...recs[j], observed_route: null };
  const r = pairedReport(plan, R(recs));
  t('AC7 a reused tuning case is excluded from the confirmation sample', [r.counts.S.tuning_excluded, r.counts.S.confirmation, r.assigned.acceptance.n], [1, 0, 6]);
  t('AC7 the assigned-arm analysis keeps substitutions; the matched-route analysis flags them',
    [r.assigned.acceptance.n, r.matched.cases, r.matched.substituted, r.matched.route_unobserved, r.matched.differences.acceptance.n], [6, 4, ['c2'], ['c3'], 4]);
}

{
  // Incomplete review and cost, and zero acceptances.
  const plan = mkPlan({ thresholds: { rework_max_diff: 0.5 } });
  const recs = goodRecords(plan).filter((x) => !(x.case === 'c0' && x.phase === 'review' && x.arm === 'jev'));
  const k = recs.findIndex((x) => x.case === 'c4' && x.arm === 'jev' && x.phase === 'build');
  recs[k] = { ...recs[k], cost: undefined };
  const r = pairedReport(plan, R(recs));
  t('AC3 missing usage lowers coverage and omits the ratio whose numerator is unknown',
    [r.cost.jev.incremental.total, r.cost.jev.incremental.per_acceptance, r.cost.jev.incremental.coverage < 1, r.cost.control.incremental.per_acceptance != null], [null, null, true, true]);
  t('AC3/AC6 coverage below the plan\'s minimum is inconclusive', r.why.some((w) => /^jev incremental cost coverage 0\.\d+, below the plan's 1$/.test(w)), true);
  t('AC5 an unobserved review leaves that case\'s rework out of the difference', r.assigned.rework.n, 5);
  const none = mkPlan();
  const zero = goodRecords(none).map((x) => (x.arm === 'control' ? { ...x, accepted: x.accepted === null ? null : false, cost: { incremental_usd: 0, subscription_usd: 0 } } : x));
  const z = pairedReport(none, R(zero));
  t('AC3 zero acceptances omit the ratio; zero cost is a known zero', [z.cost.control.accepted, z.cost.control.incremental.per_acceptance, z.cost.control.incremental.coverage], [0, null, 1]);
  t('AC3 the rendering shows the omitted ratio', /control: accepted 0; incremental charges total 0\.60, coverage 1, per acceptance omitted/.test(renderPaired(z).join('\n')), true);
}

{
  t('pairedInterval: equal differences give a point interval', pairedInterval([1, 1, 1, 1, 1], 3).interval, { low: 1, high: 1, level: 0.95 });
  t('pairedInterval: no pairs', pairedInterval([], 3), { n: 0, mean: null, interval: null, why: 'fewer than 5 pairs' });
}

// ---- the format trial preparation writes, read by the CLI ---------------------------------------
// The fixture is a plan and its results before preparation stamps the digests; frozen here as it would.
{
  const raw = readFileSync(join(FX, 'results.jsonl'), 'utf8');
  const plan = freeze(JSON.parse(readFileSync(join(FX, 'plan.json'), 'utf8')));
  const stamped = readResults(raw).records.map((x) => JSON.stringify({ ...x, plan_digest: plan.digest })).join('\n');
  const r = pairedReport(plan, readResults(stamped));
  t('fixture: a failed attempt and its retry read as two attempts, with known and unknown cost',
    [r.counts.M.jev.attempted, r.cost.jev.incremental.coverage, r.cost.jev.subscription.coverage, r.why.some((w) => /digest/.test(w))], [1, 0.5, 0.5, false]);
  t('fixture: one pair is below the plan\'s sample and inconclusive', [r.verdict, r.why[0]], ['inconclusive', '1 scored pair(s), below the plan\'s 5']);
  t('fixture: unstamped, it names its missing digests', pairedReport(JSON.parse(readFileSync(join(FX, 'plan.json'), 'utf8')), readResults(raw)).why.slice(0, 2),
    ['plan digest missing', '3 record(s) name no plan digest']);
  const S = scratch('mrr-state-');
  mkdirSync(join(S, 'workers'), { recursive: true });
  writeFileSync(join(S, 'plan.json'), JSON.stringify(plan));
  writeFileSync(join(S, 'results.jsonl'), `${stamped}\n`);
  writeFileSync(join(S, 'queue.json'), JSON.stringify({ tickets: {} }));
  const env = { ...process.env, DESK_AUTOPILOT_STATE: S, DESK_USAGE_DIR: scratch('mrr-usage-'), DESK_QUEUE: join(S, 'queue.json') };
  const args = ['--plan', join(S, 'plan.json'), '--results', join(S, 'results.jsonl')];
  const cli = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  t('the CLI prints both halves and the verdict', [cli.status, /^Shadow recommendations/.test(cli.stdout), /verdict: inconclusive\n {4}1 scored pair/.test(cli.stdout)], [0, true, true]);
  const json = spawnSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' });
  t('the CLI\'s --json carries the same verdict', json.status === 0 && JSON.parse(json.stdout).paired.verdict, 'inconclusive');
  t('the CLI refuses a plan without results', spawnSync(process.execPath, [CLI, '--plan', join(S, 'plan.json')], { env, encoding: 'utf8' }).status, 2);
  for (const [name, body] of [['cases-object', { ...plan, cases: {} }], ['null', null]]) {
    writeFileSync(join(S, `${name}.json`), JSON.stringify(body));
    const bad = spawnSync(process.execPath, [CLI, '--plan', join(S, `${name}.json`), '--results', join(S, 'results.jsonl'), '--json'], { env, encoding: 'utf8' });
    t(`the CLI reports an invalid plan (${name}) as inconclusive`, bad.status === 0 && JSON.parse(bad.stdout).paired.verdict, 'inconclusive');
  }
  writeFileSync(join(S, 'garbled.json'), '{"v": 1, ');
  const garbled = spawnSync(process.execPath, [CLI, '--plan', join(S, 'garbled.json'), '--results', join(S, 'results.jsonl'), '--json'], { env, encoding: 'utf8' });
  const gp = garbled.status === 0 ? JSON.parse(garbled.stdout).paired : null;
  t('AC6 the CLI reports a plan file that is not JSON as inconclusive, not a crash', [garbled.status, gp?.verdict, /^plan unreadable: /.test(gp?.why?.[0] ?? '')], [0, 'inconclusive', true]);
  t('the CLI still exits 1 on a plan file it cannot read', spawnSync(process.execPath, [CLI, '--plan', join(S, 'absent.json'), '--results', join(S, 'results.jsonl')], { env, encoding: 'utf8' }).status, 1);
}

{
  // Only a valid plan whose digest holds marks shadow attempts as selected.
  const plan = mkPlan();
  t('AC6/AC8 a frozen plan marks its selected shadow attempts', [...selectedAttempts(plan)], ['sh-c0', 'sh-c1', 'sh-c2', 'sh-c3', 'sh-c4', 'sh-c5']);
  t('AC6/AC8 ... a plan changed after its digest, one with none, an invalid one or none at all marks nothing',
    [{ ...plan, seed: 8 }, { ...plan, digest: undefined }, mkPlan({ rubric: '' }), null].map((p) => selectedAttempts(p).size), [0, 0, 0, 0]);
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
