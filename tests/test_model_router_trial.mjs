// suite: model router paired sandbox trials (frozen plan, fixture trial on a synthetic endpoint, pilot-only reports)
// layer: L2
// covers: desk/bin/model-router-trial.mjs
// A fixture pilot: shadow rows in auditJoin's shape, an approved case list with thresholds, and task
// trees beside it. prepare, run and report run as the CLI with a preload that refuses every socket and
// fetch, on a usage dir holding a copy of live qualification state, so the live results ledger and
// its gate verdict can be compared byte for byte.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { benchStanding, readResults as readBenchResults } from '../desk/bin/bench-gate.mjs';
import { pairedReport, planDigest, planInvalid, readResults, selectedAttempts } from '../desk/bin/model-router-report.mjs';
import { buildPlan, parseArgs, prepare, runTrial, syntheticRunner, treeDigest } from '../desk/bin/model-router-trial.mjs';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'desk', 'bin', 'model-router-trial.mjs');
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const throws = (f) => { try { f(); return null; } catch (e) { return e.message; } };

const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const SONNET = 'claude/claude-sonnet-5-5@claude-code:medium';
const KIMI = 'opencode-go/kimi-k3.1-pro@claude-code:high';
const BASE = 'a'.repeat(40);

const dir = scratch('mrt-');
const writeJson = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2)); return p; };

// ---- the fixture --------------------------------------------------------------------------------
const row = (attempt, { control = OPUS, jev = SONNET, observation = 'observed', jevStatus = 'recommended', tier = 'M' } = {}) => ({
  attempt, ticket: `RS-${attempt}`, tier, observation, decision_id: `d-${attempt}`, policy_digest: 'p1',
  recommendations: observation === 'observed' ? { fallback: OPUS, control: { route: control, reason: 'order' }, jev: { status: jevStatus, route: jevStatus === 'skipped' ? null : jev, reason: 'rule' } } : null,
});
const rows = [
  row('sh-a'), row('sh-b', { jev: KIMI }), row('sh-c', { tier: 'S' }), row('sh-d', { jev: OPUS }), row('sh-e'),
  row('sh-f', { observation: 'skipped' }), row('sh-g', { jevStatus: 'skipped' }),
];
const audit = writeJson(join(dir, 'audit.json'), rows);
const tasks = [];
for (const id of ['case-a', 'case-b', 'case-c', 'case-d', 'case-g']) {
  writeJson(join(dir, 'trees', id, 'meta.json'), { id });
  writeFileSync(join(dir, 'trees', id, 'src.txt'), 'old\n');
  tasks.push({ id, prompt: `Make src.txt say new (${id}).`, base: BASE, tree: `trees/${id}`, checks: [{ name: 'says new', run: 'grep -q new src.txt' }] });
}
const tasksFile = writeJson(join(dir, 'tasks.json'), { tasks });
const thresholds = { min_pairs: 1, cost_coverage_min: 0.5, acceptance_min_diff: null, rework_max_diff: null, elapsed_max_diff_ms: null, cost_max_diff_usd: null };
const SPEC = {
  seed: 11, rubric: 'bench-rubric', shared_cost: 'split', thresholds, tuning_fraction: 0.34,
  limits: { attempt_usd: 0.5, total_usd: 10, timeout_s: 30, retries: 1 },
  cases: [
    { attempt: 'sh-a', task: 'case-a' }, { attempt: 'sh-b', task: 'case-b' }, { attempt: 'sh-c', task: 'case-c' },
    { attempt: 'sh-d', task: 'case-d' }, { attempt: 'sh-f', task: 'case-f' }, { attempt: 'sh-g', task: 'case-g' }, { attempt: 'sh-z', task: 'case-z' },
  ],
};
const spec = writeJson(join(dir, 'spec.json'), SPEC);

// Every socket and fetch refused and logged, so a provider call anywhere would show.
const netLog = join(dir, 'net.log');
const preload = join(dir, 'no-network.mjs');
writeFileSync(preload, `import net from 'node:net';
import { appendFileSync } from 'node:fs';
const deny = (what) => { appendFileSync(process.env.NET_LOG, what + '\\n'); throw new Error('network refused: ' + what); };
net.Socket.prototype.connect = function () { return deny('socket'); };
globalThis.fetch = async () => deny('fetch');
`);
// A copy of live qualification state: one bench results line the gate passes an endpoint model on.
const usage = join(dir, 'usage');
const ledger = join(usage, 'bench-results.jsonl');
const liveLine = { at: '2026-12-01T00:00:00Z', report: '/bench/report.md', plans: '/bench/plans.json', baseline: 'opus', baseline_why: 'its one arm on Claude',
  arms: [{ arm: 'opus', model: 'claude-opus-5-5', vendor: 'claude', ran: ['x'], accepted: 1, rejected: 0, failed: 0, pass_rate: 1, gbp_per_task: 2 },
    { arm: 'kimi', model: 'opencode-go/kimi-k3.1-pro', vendor: 'opencode-go', ran: ['x'], accepted: 1, rejected: 0, failed: 0, pass_rate: 1, gbp_per_task: 1 }] };
mkdirSync(usage, { recursive: true });
writeFileSync(ledger, `${JSON.stringify(liveLine)}\n`);
const ledgerBytes = readFileSync(ledger);
const standing = () => benchStanding('opencode-go/kimi-k3.1-pro', readBenchResults(ledger));
const verdictBefore = JSON.stringify([standing().passed, standing().why]);

const env = { ...process.env, DESK_USAGE_DIR: usage, NET_LOG: netLog };
const cli = (...args) => spawnSync(process.execPath, ['--import', preload, CLI, ...args], { env, encoding: 'utf8' });
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

// ---- AC1, AC3: preparation ----------------------------------------------------------------------
const out = join(dir, 'pilot');
let r = cli('prepare', '--spec', spec, '--tasks', tasksFile, '--out', out, '--audit', audit);
if (r.status !== 0) console.log(r.stderr);
t('AC1 prepare writes the plan', [r.status, existsSync(join(out, 'plan.json'))], [0, true]);
const plan = readJson(join(out, 'plan.json'));
t('AC1 the plan records its own digest, and the report reads it as valid', [plan.digest === planDigest(plan), planInvalid(plan)], [true, null]);
t('AC1 approved disagreements are selected, an approved agreement is kept unselected',
  plan.cases.map((c) => [c.id, c.eligible, c.selected]), [['case-a', true, true], ['case-b', true, true], ['case-c', true, true], ['case-d', false, false]]);
t('AC1 exclusions are frozen with why: no record, not observed, no routes, and a disagreement nobody approved',
  plan.excluded.map((x) => [x.attempt, x.why]), [['sh-e', 'not_approved'], ['sh-f', 'not_observed'], ['sh-g', 'no_routes'], ['sh-z', 'no_shadow_record']]);
t('AC1 held-out and tuning cases: the rounded share by the seeded draw', plan.cases.filter((c) => c.selected).map((c) => [c.id, c.set]),
  [['case-a', 'held_out'], ['case-b', 'held_out'], ['case-c', 'tuning']]);
const a = plan.cases[0];
t('AC1 each case records its routes, base commit, staged tree, checks and source', [a.routes, a.base, a.tree === treeDigest(join(dir, 'trees', 'case-a')), a.checks.length, a.source],
  [{ control: OPUS, jev: SONNET }, BASE, true, 1, { attempt: 'sh-a', ticket: 'RS-sh-a', decision_id: 'd-sh-a' }]);
t('AC1 ... and an initial request and input digest per arm, which differ only by route',
  [Object.keys(a.requests), a.requests.control !== a.requests.jev, /^[0-9a-f]{64}$/.test(a.inputs.control) && /^[0-9a-f]{64}$/.test(a.inputs.jev)], [['control', 'jev'], true, true]);
t('AC1 the plan records policy versions, seed, thresholds, rubric and the per-attempt and total exposure limits',
  [plan.versions.policies, plan.versions.plan, plan.seed, plan.thresholds, plan.rubric, plan.limits],
  [['p1'], 1, 11, thresholds, 'bench-rubric', SPEC.limits]);
t('AC1 the selection rules are written into the plan', [plan.rules.tuning_fraction, typeof plan.rules.selection], [0.34, 'string']);
t('AC1 each case\'s tree is staged in the pilot folder', ['case-a', 'case-d'].map((id) => treeDigest(join(out, 'staged', id)) === plan.cases.find((c) => c.id === id).tree), [true, true]);
t('AC1 the frozen plan selects its shadow attempts for the shadow report', [...selectedAttempts(plan)].sort(), ['sh-a', 'sh-b', 'sh-c']);
t('AC3 preparation made no network call', existsSync(netLog), false);

const out2 = join(dir, 'pilot-2');
cli('prepare', '--spec', spec, '--tasks', tasksFile, '--out', out2, '--audit', audit);
t('repeatability: the same inputs freeze the same plan', readJson(join(out2, 'plan.json')).digest, plan.digest);
r = cli('prepare', '--spec', spec, '--tasks', tasksFile, '--out', out, '--audit', audit);
t('AC1 preparing again with the same inputs leaves the frozen plan alone', [r.status, /already frozen, unchanged/.test(r.stdout)], [0, true]);
writeJson(join(dir, 'spec-moved.json'), { ...SPEC, thresholds: { ...thresholds, min_pairs: 2 } });
r = cli('prepare', '--spec', join(dir, 'spec-moved.json'), '--tasks', tasksFile, '--out', out, '--audit', audit);
t('AC1 a frozen plan cannot be changed in place', [r.status, /holds another frozen plan/.test(r.stderr)], [2, true]);
t('the spec is checked: limits', /attempt_usd/.test(throws(() => buildPlan({ ...SPEC, limits: { ...SPEC.limits, attempt_usd: 0 } }, [], rows))), true);
t('the spec is checked: a case approved twice', /approved twice/.test(throws(() => buildPlan({ ...SPEC, cases: [SPEC.cases[0], SPEC.cases[0]] }, [], rows))), true);
t('the command needs its folders', /prepare needs --spec and --tasks/.test(throws(() => parseArgs(['prepare', '--out', 'x']))), true);

// ---- AC2, AC3, AC4: the fixture trial -----------------------------------------------------------
// case-a: control fails once with a known cost and no observed route, then is retried; Jev writes its
// model's name into the file. case-b: Jev's endpoint substitutes another route and reports no cost.
const endpoint = writeJson(join(dir, 'endpoint.json'), { cases: {
  'case-a': {
    control: [{ status: 'failed', why: 'timeout', observed_route: null, elapsed_ms: 100, cost: { incremental_usd: 0.1, subscription_usd: 0 } },
      { write: { 'src.txt': 'new\n' }, elapsed_ms: 200, cost: { incremental_usd: 0.2, subscription_usd: 0 } }],
    jev: [{ write: { 'src.txt': 'new\n', 'NOTES.md': 'made by claude-sonnet-5-5 on the jev arm\n' }, elapsed_ms: 150, cost: { incremental_usd: 0.1, subscription_usd: 0 } }],
  },
  'case-b': {
    control: [{ write: { 'src.txt': 'still old\n' }, elapsed_ms: 300, cost: { incremental_usd: 0.3, subscription_usd: 0 } }],
    jev: [{ write: { 'src.txt': 'new\n' }, observed_route: OPUS, elapsed_ms: 250 }],
  },
  'case-c': {
    control: [{ write: { 'src.txt': 'new\n' }, elapsed_ms: 100, cost: { incremental_usd: 0.1, subscription_usd: 0 } }],
    jev: [{ write: { 'src.txt': 'new\n' }, elapsed_ms: 90, cost: { incremental_usd: 0.05, subscription_usd: 0 } }],
  },
} });
r = cli('run', '--out', out, '--synthetic', endpoint);
if (r.status !== 0) console.log(r.stderr);
t('AC2 the fixture trial runs', r.status, 0);
const calls = readFileSync(join(out, 'trial', 'endpoint.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('AC2 only selected cases run, every attempt reaching the endpoint', calls.map((c) => `${c.case}.${c.arm}.${c.attempt}`).sort(),
  ['case-a.control.1', 'case-a.control.2', 'case-a.jev.1', 'case-b.control.1', 'case-b.jev.1', 'case-c.control.1', 'case-c.jev.1']);
const byCase = (id) => calls.filter((c) => c.case === id);
t('AC2 each arm receives the same prompt, staged tree and time limit, only the route differs',
  ['case-a', 'case-b', 'case-c'].map((id) => [new Set(byCase(id).map((c) => `${c.prompt}|${c.tree}|${c.timeout_s}`)).size, new Set(byCase(id).map((c) => c.route)).size]),
  [[1, 2], [1, 2], [1, 2]]);
t('AC2 the staged tree each attempt starts from is the frozen one', calls.every((c) => c.tree === plan.cases.find((p) => p.id === c.case).tree), true);
t('AC2 every attempt has its own throwaway workspace, removed afterwards', [new Set(calls.map((c) => c.wt)).size, calls.some((c) => existsSync(c.wt))], [7, false]);
const results = readResults(readFileSync(join(out, 'results.jsonl'), 'utf8'));
const rec = (id) => results.records.find((x) => x.id === id);
t('AC2 the checks are the same for both arms and decide acceptance', ['case-b.control.1.build', 'case-b.jev.1.build'].map((id) => rec(id).accepted), [false, true]);
t('AC2 review and rework are not observed: no review record, rework unknown', [results.records.some((x) => x.phase === 'review'), results.records.every((x) => x.rework === null)], [false, true]);
const sheet = readFileSync(join(out, 'trial', 'blind', 'sheets', 'case-a.md'), 'utf8');
t('AC2 the scoring sheet hides route identity', [/claude-sonnet-5-5|claude-opus-5-5|sonnet|opus|\bjev\b/i.test(sheet), sheet.includes('[redacted]'), /^## Change [AB]$/m.test(sheet)], [false, true, true]);
t('AC2 the key to the letters is kept apart', Object.keys(readJson(join(out, 'trial', 'blind', 'key.json')).tasks).sort(), ['case-a', 'case-b', 'case-c']);
t('AC4 a failed attempt and its retry are separate records with requested and observed routes and known cost',
  [rec('case-a.control.1.build'), rec('case-a.control.2.build')].map((x) => [x.attempt, x.status, x.requested_route, x.observed_route, x.cost.incremental_usd]),
  [[1, 'failed', OPUS, null, 0.1], [2, 'completed', OPUS, OPUS, 0.2]]);
t('AC4 a substituted route and an unknown cost are recorded as such', [rec('case-b.jev.1.build').requested_route, rec('case-b.jev.1.build').observed_route, rec('case-b.jev.1.build').cost], [KIMI, OPUS, null]);
t('AC4 every record carries the plan digest and the input digest the plan froze', results.records.every((x) => x.plan_digest === plan.digest && x.input_digest === plan.cases.find((c) => c.id === x.case).inputs[x.arm]), true);
const paired = pairedReport(plan, results);
t('AC4 the report takes both attempts: no record invalid, repeated or off-plan', [paired.duplicates, paired.invalid, paired.why.some((w) => /invalid|digest|rubric|did not select/.test(w))], [0, {}, false]);
// case-a and case-b are held out (above), so the report reads the failed attempt, the retry, the
// substitution and the unknown cost; case-c, the tuning case, is left out of its figures.
t('AC4 ... the failed attempt counts in its arm\'s cost, the unknown cost lowers coverage, the substitution and the unobserved route are named',
  [Math.round(paired.cost.control.incremental.total * 100) / 100, paired.cost.control.incremental.coverage, paired.cost.jev.incremental.coverage,
    paired.matched.substituted, paired.matched.route_unobserved],
  [0.6, 1, 0.5, ['case-b'], ['case-a']]);
t('AC3 the fixture trial made no network call', existsSync(netLog), false);
r = cli('run', '--out', out, '--synthetic', endpoint);
t('a trial runs once per plan', [r.status, /already holds this trial's outcomes/.test(r.stderr)], [2, true]);
r = cli('prepare', '--spec', spec, '--tasks', tasksFile, '--out', out, '--audit', audit);
t('AC1 no plan is prepared where outcomes exist', [r.status, /a plan is frozen before any/.test(r.stderr)], [2, true]);

cli('run', '--out', out2, '--synthetic', endpoint);
t('repeatability: the same plan and endpoint record the same attempts', readFileSync(join(out2, 'results.jsonl'), 'utf8'), readFileSync(join(out, 'results.jsonl'), 'utf8'));

// ---- the trial's guards -------------------------------------------------------------------------
{
  const tight = join(dir, 'pilot-tight');
  prepare({ spec: writeJson(join(dir, 'spec-tight.json'), { ...SPEC, limits: { ...SPEC.limits, attempt_usd: 0.25, total_usd: 0.5 } }), tasks: tasksFile, out: tight, audit });
  const run = runTrial({ out: tight }, { runner: syntheticRunner(readJson(endpoint)) });
  t('the total exposure limit stops further attempts, an unknown cost counting at the attempt limit', [run.records.length <= 3, /total exposure limit/.test(run.stopped)], [true, true]);
  const moved = join(dir, 'pilot-moved');
  prepare({ spec, tasks: tasksFile, out: moved, audit });
  writeFileSync(join(moved, 'staged', 'case-a', 'src.txt'), 'new\n');
  t('a staged tree changed after the plan was frozen is refused before any attempt', /staged tree of case-a changed/.test(throws(() => runTrial({ out: moved, synthetic: endpoint }))), true);
  t('... and nothing was recorded', existsSync(join(moved, 'results.jsonl')), false);
}

// ---- AC5: the reports stay in the pilot folder --------------------------------------------------
r = cli('report', '--out', out);
if (r.status !== 0) console.log(r.stderr);
t('AC5 the report runs and prints the paired verdict', [r.status, /verdict: (inconclusive|no_go|eligible_for_confirmation)/.test(r.stdout)], [0, true]);
t('AC5 the paired report is written in the pilot folder', /^Paired sandbox evidence/.test(readFileSync(join(out, 'paired-report.txt'), 'utf8')), true);
t('AC5 the bench report and its results line stay in the pilot folder',
  [existsSync(join(out, 'trial', 'report.md')), readFileSync(join(out, 'trial', 'bench-results.jsonl'), 'utf8').trim().split('\n').length], [true, 1]);
t('AC5 the live results ledger is byte-identical', readFileSync(ledger).equals(ledgerBytes), true);
t('AC5 ... and the report says so', /byte-identical/.test(r.stderr), true);
t('AC5 the live eligibility verdict is unchanged', JSON.stringify([standing().passed, standing().why]), verdictBefore);
t('AC3 reporting made no network call', existsSync(netLog), false);
r = cli('report', '--out', out, '--json');
t('the report\'s --json carries the verdict and the ledger check', r.status === 0 && [typeof JSON.parse(r.stdout).paired.verdict, JSON.parse(r.stdout).ledger.unchanged], ['string', true]);

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
