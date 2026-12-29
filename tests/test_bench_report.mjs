// suite: bench report (each arm beside the Phase 0 baseline)
// layer: L2
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBaseline, loadBaseline, loadRun, renderReport, resultsLine, loadPlans, planFor, armValue, runChecks, checksCell, inputEquivalent, NO_BASELINE, NOT_SCORED, NOT_PRICED, NOT_AVAILABLE, WEEKLY_POINTS, MONTH_HOURS } from '../desk/bin/bench-report.mjs';
import { report as phase0, figureLines, totalOf } from '../desk/bin/phase0-report.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'bench-report.mjs');
const dir = realpathSync(scratch('bench-report-test-'));
const USAGE = join(dir, 'usage');
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, DESK_USAGE_DIR: USAGE } });

const tok = (uncached, cacheWrite, cacheRead, output) => ({ uncached, cacheWrite, cacheRead, output });
// A bench output folder as bench.mjs leaves it. `runs` maps task -> arm -> the run's result fields,
// or 'not run'.
function benchOut(name, runs) {
  const out = join(dir, name, 'bench-out');
  const set = join(dir, name, 'tasks.json');
  mkdirSync(join(out, 'runs'), { recursive: true });
  writeFileSync(set, JSON.stringify({ tasks: Object.keys(runs).map((id) => ({ id, prompt: `Ticket ${id}` })) }));
  const tasks = Object.entries(runs).map(([task, arms]) => ({ task, order: Object.keys(arms), runs: Object.entries(arms).map(([arm, r]) => {
    if (r === 'not run') return { arm, status: 'not run', why: 'stopped: the cap was reached', dir: null };
    const d = join(out, 'runs', `${task}.${arm}.k`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'result.json'), JSON.stringify({ task, arm, ...r }));
    return { arm, status: r.status, dir: d };
  }) }));
  writeFileSync(join(out, 'run.json'), JSON.stringify({ seed: '7', tasks }));
  return { set, out };
}
const q = (account, points) => ({ account, before: 10, after: points == null ? null : 10 + points, points });

// Two arms over the same four tasks: opus accepts three, sonnet two, one sonnet run failed.
const twoArms = benchOut('two', {
  t1: { opus: { status: 'accepted', tokens: tok(100, 1000, 5000, 300), quota: q('ben', 2) }, sonnet: { status: 'accepted', tokens: tok(50, 500, 2000, 200), quota: q('ben', 1) } },
  t2: { opus: { status: 'accepted', tokens: tok(300, 3000, 7000, 500), quota: q('ben', 4) }, sonnet: { status: 'rejected', tokens: tok(9, 9, 9, 9), quota: q('ben', 1) } },
  t3: { opus: { status: 'accepted', tokens: tok(200, 2000, 6000, 400), quota: q('work', 3) }, sonnet: { status: 'failed', why: 'timed out', tokens: null, quota: q('ben', null) } },
  t4: { opus: { status: 'rejected', tokens: tok(1, 1, 1, 1), quota: q('ben', 5) }, sonnet: { status: 'accepted', tokens: tok(70, 700, 3000, 250), quota: q('ben', 2) } },
});
const blind = join(twoArms.out, 'blind');
mkdirSync(blind, { recursive: true });
writeFileSync(join(blind, 'joined.json'), JSON.stringify({ arms: { opus: { scores: [{ task: 't1', score: 4 }, { task: 't2', score: 5 }] }, sonnet: { scores: [{ task: 't1', score: 3 }] } }, left_out: [{ task: 't4', why: 'letter B has no score' }], no_change: [] }));

// A Phase 0 baseline as phase0-report.mjs prints it, its total section from its own renderer.
const header = phase0({ slug: 'o/r', batches: [], days: 7, now: Date.parse('2026-11-05T12:00:00.000Z'), ci: false, repo: null, root: null, installed: null,
  levers: { on: [], unknown: [] }, answered: {}, contract: null, memoryIndex: null });
const f = totalOf([]);
Object.assign(f, { tickets: 5, accepted: 4, accKnown: 3, accInput: 3_000_000, accOutput: 60_000, accCost: 12, fixTries: 6, quota: { 1762300000: { min: 0.2, max: 0.5 }, 1762900000: { min: 0, max: 0.1 } } });
const baselineText = [header[0], 'main checkout: …', '', 'batch DS-1:', '  per accepted ticket: 1 input tokens · 1 output tokens · $0.01 API-equivalent, over 1 of 1', '',
  'total:', ...figureLines(f, { ci: 'not read (--no-ci)', quotaMissing: 'unreadable' }).map((l) => `  ${l}`), '', 'Usage readings name no login.'].join('\n');
writeFileSync(join(twoArms.out, 'phase0-baseline.txt'), baselineText);

// The baseline's own figures, read from its total section and not a batch's.
const b = parseBaseline(baselineText);
t('the baseline date is its last day', b.date, '2026-11-05');
t('the baseline per accepted ticket', JSON.stringify(b.perTicket), '{"input":1000000,"output":20000,"over":3}');
t('the baseline repair cycles', b.fixTries, 1.5);
t('the baseline quota points add up its windows', b.quotaPoints, 40);
const empty = parseBaseline(header.join('\n'));
t('a baseline with nothing accepted says so', `${empty.perTicketWhy} ${empty.fixTries} ${empty.quotaPoints}`, 'no ticket accepted null null');
t('text that is not a baseline is refused', parseBaseline('hello\ntotal:\n').why, 'its first line is not a PHASE 0 BASELINE header');

// A plan table: opus on a USD plan with a 5-hour and a weekly window, sonnet on a stale plan whose
// allowance is per model.
const plansTable = {
  rates: [{ currency: 'USD', toGBP: 0.8, read: '2026-11-01' }],
  plans: [
    { provider: 'Anthropic', plan: 'Max', price: 100, currency: 'USD', read: '2026-11-01', url: 'https://example.com/max',
      windows: [{ name: '5-hour', hours: 5, size: 30, unit: WEEKLY_POINTS }, { name: 'weekly', hours: 168, size: 100, unit: WEEKLY_POINTS }], serves: [{ arm: 'opus' }] },
    { provider: 'Go', plan: 'Plus', price: 40, currency: 'USD', read: '2026-09-01', url: 'https://example.com/go',
      windows: [{ name: '5-hour', hours: 5, size: 12, unit: 'usd' }],
      serves: [{ model: 'kimi' }, { arm: 'sonnet', windows: [{ name: '5-hour', hours: 5, size: 6, unit: WEEKLY_POINTS }, { name: 'monthly', hours: MONTH_HOURS, size: 30, unit: WEEKLY_POINTS }] }] },
  ],
};
writeFileSync(join(twoArms.out, 'plans.json'), JSON.stringify(plansTable));

// AC1 to AC3: the CLI writes report.md with both arms beside the baseline.
let r = run('--tasks', twoArms.set);
if (r.status !== 0) console.log(r.stderr);
t('the report runs', r.status, 0);
const text = readFileSync(join(twoArms.out, 'report.md'), 'utf8');
t('it prints where it wrote', r.stdout.includes(`report: ${join(twoArms.out, 'report.md')}`), true);
// DS-1038: each report written appends one results line, the levers gate's input.
const results = readFileSync(join(USAGE, 'bench-results.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('DS-1038 one results line names the report and its plan table', [results.length, results[0].report, results[0].plans].join(' | '), `1 | ${join(twoArms.out, 'report.md')} | ${join(twoArms.out, 'plans.json')}`);
t('each arm\'s pass rate over its scored and failed runs and its £ per accepted task as a number', results[0].arms.map((a) => `${a.arm} ${a.pass_rate} ${a.gbp_per_task?.toFixed(2)} ${a.score}`).join(' / '), 'opus 0.75 0.55 4.5 / sonnet 0.5 1.60 3');
// An endpoint arm stopped before any run recorded no model: it is not a second arm on Claude, so the
// report keeps its one baseline arm.
const skipped = benchOut('skipped', { s1: { opus: { status: 'accepted', model: 'opus', tokens: tok(1, 1, 1, 1) }, 'go-kimi': 'not run' } });
const skippedLine = resultsLine({ report: 'r', plans: 'p', figures: renderReport({ out: skipped.out, run: loadRun(skipped.out), joined: null, baseline: { ok: false, why: 'x', path: 'p' } }).figures });
t('DS-1200 an arm skipped before any run has no vendor, and the Claude arm stays the baseline',
  [skippedLine.baseline, skippedLine.arms.find((a) => a.arm === 'go-kimi')?.vendor].join(' | '), 'opus | ');
t('DS-1038 each arm names the tasks it ran, so the gate compares like with like', results[0].arms.every((a) => Array.isArray(a.ran) && a.ran.length > 0), true);
t('DS-1343 two arms on Claude and none named: the one named opus is the baseline, and why', [results[0].baseline, results[0].baseline_why].join(' | '), 'opus | it has 2 arms on Claude (opus, sonnet) and no --baseline-arm, so the one named opus');
r = run('--tasks', twoArms.set, '--baseline-arm', 'sonnet');
const named = JSON.parse(readFileSync(join(USAGE, 'bench-results.jsonl'), 'utf8').trim().split('\n').at(-1));
t('DS-1343 --baseline-arm names the baseline among two arms on Claude', [r.status, named.baseline, named.baseline_why].join(' | '), '0 | sonnet | named by --baseline-arm');
r = run('--tasks', twoArms.set, '--baseline-arm', 'go-kimi');
t('DS-1343 --baseline-arm naming no arm on Claude is refused, and no line is written',
  [r.status, r.stderr.trim(), readFileSync(join(USAGE, 'bench-results.jsonl'), 'utf8').trim().split('\n').length].join(' | '), '2 | --baseline-arm go-kimi is not an arm on Claude in this report (its arms on Claude: opus, sonnet) | 2');
const fig = (arm, vendor) => ({ arm, model: arm, vendor, accepted: 1, rejected: 0, failed: 0 });
const ruled = resultsLine({ report: 'r', plans: 'p', figures: [fig('go-kimi', 'opencode-go'), fig('sonnet', 'claude'), fig('pack-4b', 'claude')] });
t('DS-1343 two arms on Claude, none named opus: the first in arm order, and why', [ruled.baseline, ruled.baseline_why].join(' | '), 'sonnet | it has 2 arms on Claude (sonnet, pack-4b) and no --baseline-arm, so the first in arm order');
const noClaude = resultsLine({ report: 'r', plans: 'p', figures: [fig('go-kimi', 'opencode-go')] });
t('DS-1343 no arm on Claude: no baseline arm, and why', [noClaude.baseline, noClaude.baseline_why].join(' | '), ' | it has no arm on Claude');
const row = (label) => text.split('\n').find((l) => l.startsWith(`| ${label} |`))?.split(' | ').slice(1).map((c) => c.replace(/ \|$/, ''));
t('AC1 one table holds both arms', text.includes('| Figure | Phase 0 baseline | opus | sonnet |'), true);
t('AC1 tasks accepted of tasks run, a failed run in neither', row('Tasks accepted, of tasks run').slice(1).join(' / '), '3 of 4 / 2 of 3');
t('AC1 runs failed', row('Runs failed (not counted)').slice(1).join(' / '), '0 / 1');
t('AC1 mean blind score', row('Mean blind score (1 to 5)').slice(1).join(' / '), '4.50 (2 scored) / 3.00 (1 scored)');
t('DS-1226 no judge.json, no judge row', text.includes('| Blind score judge |'), false);
writeFileSync(join(blind, 'judge.json'), JSON.stringify({ judge: 'ChatGPT', tool: 'codex', version: '0.98.0', scored: ['t1'], left_blank: [] }));
t('DS-1226 AC4 run again, the report names the judge under the blind score row', run('--tasks', twoArms.set).status === 0
  && readFileSync(join(twoArms.out, 'report.md'), 'utf8').includes('| Mean blind score (1 to 5) | — | 4.50 (2 scored) | 3.00 (1 scored) |\n| Blind score judge | — | scored blind by ChatGPT (codex 0.98.0) | scored blind by ChatGPT (codex 0.98.0) |\n'), true);
// Two judges: each arm's cell names the judge its scores came from, and a same-vendor score is said.
const oneJudge = readFileSync(join(blind, 'joined.json'), 'utf8');
const twoJudges = JSON.parse(oneJudge);
twoJudges.arms.opus.scores = twoJudges.arms.opus.scores.map((s) => ({ ...s, judge: 'ChatGPT' }));
twoJudges.arms.sonnet.scores = twoJudges.arms.sonnet.scores.map((s) => ({ ...s, judge: 'Claude' }));
writeFileSync(join(blind, 'joined.json'), JSON.stringify(twoJudges));
writeFileSync(join(blind, 'judge-claude.json'), JSON.stringify({ judge: 'Claude', tool: 'claude', version: '2.1.0', scored: ['t1'], left_blank: [] }));
t('DS-1836 AC3 with two judges, each arm names the judge its scores came from', run('--tasks', twoArms.set).status === 0
  && readFileSync(join(twoArms.out, 'report.md'), 'utf8').includes('| Blind score judge | — | scored blind by ChatGPT (codex 0.98.0) | scored blind by Claude (claude 2.1.0) |\n'), true);
writeFileSync(join(blind, 'joined.json'), JSON.stringify({ ...JSON.parse(oneJudge), same_vendor: [{ task: 't1', arm: 'sonnet' }] }));
t('DS-1836 AC3 a score from the arm\'s own vendor is said, with the command that fixes it', run('--tasks', twoArms.set).status === 0
  && readFileSync(join(twoArms.out, 'report.md'), 'utf8').includes('Blind scores: sonnet scored by a judge of its own vendor. Run `bench-blind.mjs judge --judge claude`'), true);
writeFileSync(join(blind, 'joined.json'), oneJudge);
rmSync(join(blind, 'judge-claude.json'));
rmSync(join(blind, 'judge.json'));
t('AC1 a left-out sheet is named', /1 sheet\(s\) left out.*t4 \(letter B has no score\)/.test(text), true);
t('AC2 median uncached input over accepted tasks only', row('Median uncached input tokens per accepted task').slice(1).join(' / '), '200 / 60');
t('AC2 median cache-write', row('Median cache-write tokens per accepted task').slice(1).join(' / '), '2,000 / 600');
t('AC2 median cache-read', row('Median cache-read tokens per accepted task').slice(1).join(' / '), '6,000 / 2,500');
t('AC2 median output', row('Median output tokens per accepted task').slice(1).join(' / '), '400 / 225');
t('AC2 quota points per accepted task, per account', row('Claude quota points per accepted task (median), per account').slice(1).join(' / '), 'ben: 3 · work: 3 / ben: 1.5');
t('AC2 quota used by every run, an unreadable one named', row('Claude quota points used by every run, per account').slice(1).join(' / '), 'ben: 11 · work: 3 / ben: 4, 1 run(s) unreadable');
t('a Claude arm spends no Codex allowance', row('Codex quota points used by every run, per account').join(' / '), '— / — / —');
t('the OpenCode Go rows say they count the bench\'s own use only', row("OpenCode Go quota points used by every run, per account (a share of each model's weekly allowance; the bench's own use only: Go publishes no meter)")?.join(' / '), '— / — / —');
t('AC3 the baseline is named with its date', text.includes(`Phase 0 baseline: the 7 day(s) to 2026-11-05, from ${join(twoArms.out, 'phase0-baseline.txt')}`), true);
t('AC3 baseline tokens per accepted ticket', `${row('Input tokens of all kinds per accepted task (median)')[0]} / ${row('Median output tokens per accepted task')[0]}`,
  '1,000,000 (mean over 3 ticket(s)) / 20,000 (mean over 3 ticket(s))');
t('AC3 baseline quota per accepted ticket', row('Claude quota points per accepted task (median), per account')[0], 'signed-in login: 10.00 (40 point(s) ÷ 4 accepted)');
t('AC3 baseline repair cycles per ticket', row('Repair cycles per ticket')[0], '1.50 (fix tries per accepted ticket)');
t('per-run cache writes count rejected runs too, never a failed one', row('Median cache-write tokens per scored run').slice(1).join(' / '), '1,500 / 500');
t('an arm whose model no price list covers is not priced in input-equivalent tokens',
  row('Median input-equivalent tokens per scored run (every kind at its list price, as uncached input)').slice(1).join(' / '), `${NOT_PRICED} / ${NOT_PRICED}`);

// Input-equivalent tokens: each kind at the opus list price over uncached input (cache write 5/4,
// cache read 0.2/4, output 20/4), over the scored runs; the failed run counts in no figure. p1 is
// 100 + (1000·5 + 5000·0.2 + 300·20)/4 = 3,100, and p2 and p3 sit either side of it, so the median
// is the priced run's.
t('input-equivalent prices every kind at its opus rate', Math.round(inputEquivalent(tok(100, 1000, 5000, 300), 'opus')), 3100);
t('input-equivalent prices a cache write at the 5-minute rate', Math.round(inputEquivalent(tok(0, 1000, 0, 0), 'opus')), 1250);
t('input-equivalent uses the base tier on a run\'s summed tokens', Math.round(inputEquivalent(tok(200000, 0, 0, 0), 'haiku')), 200000);
t('input-equivalent is null for a model with no price', inputEquivalent(tok(1, 0, 0, 0), 'gpt-9'), null);
const perRun = benchOut('per-run', {
  p1: { pack: { status: 'accepted', model: 'opus', tokens: tok(100, 1000, 5000, 300) } },
  p2: { pack: { status: 'rejected', model: 'opus', tokens: tok(1000, 0, 0, 0) } },
  p3: { pack: { status: 'rejected', model: 'opus', tokens: tok(5000, 0, 0, 0) } },
  p4: { pack: { status: 'failed', model: 'opus', tokens: tok(99999, 0, 0, 0) } },
});
r = run('--tasks', perRun.set);
t('the per-run report runs', r.status, 0);
const pricedText = readFileSync(join(perRun.out, 'report.md'), 'utf8');
t('AC2 median input-equivalent tokens per scored run', pricedText.includes('| Median input-equivalent tokens per scored run (every kind at its list price, as uncached input) | no baseline | 3,100 |'), true);
t('AC2 median cache-write tokens per scored run', pricedText.includes('| Median cache-write tokens per scored run | no baseline | 0 |'), true);
t('the arms\' input of all kinds is beside it', row('Input tokens of all kinds per accepted task (median)').slice(1).join(' / '), '8,200 / 3,160');
t('no verdict is given', /verdict|keep|drop/i.test(text), false);
t('the CLI prices each arm from <out>/plans.json', row('£ per accepted task').slice(1).map((c) => c.slice(0, 5)).join(' / '), '£0.55 / £1.60');

// £ per accepted task and accepted tasks per 5-hour window, priced from the plan table.
const NOW = Date.parse('2026-11-10T12:00:00Z');
const plansFile = (name, table) => { const p = join(dir, `${name}.json`); writeFileSync(p, JSON.stringify(table)); return loadPlans(p); };
const priced = (table, name = 'plans') => {
  const rep = renderReport({ out: twoArms.out, run: loadRun(twoArms.out), joined: null, baseline: { ok: false, why: 'x', path: 'p' }, plans: plansFile(name, table), now: NOW }).text;
  const cells = (label) => rep.split('\n').find((l) => l.startsWith(`| ${label} |`))?.split(' | ').slice(2).map((c) => c.replace(/ \|$/, '')).join(' / ');
  return { rep, perTask: cells('£ per accepted task'), perWindow: cells('Accepted tasks per 5-hour window') };
};
const p1 = priced(plansTable);
t('AC1 £ per accepted task, the tightest window binding', p1.perTask,
  '£0.55 (£80.00 a month ÷ 145 task(s), bound by the weekly window) / £1.60 (£32.00 a month ÷ 20.0 task(s), bound by the monthly window) (stale: price read 2026-09-01, 70 days ago)');
t('AC1 accepted tasks per 5-hour window, a per-model allowance for sonnet', p1.perWindow,
  '10.0 (30 weekly points ÷ 3 per accepted task) / 4.0 (6 weekly points ÷ 1.5 per accepted task) (stale: price read 2026-09-01, 70 days ago)');
t('AC1 the value rows sit beside accepted tasks and blind score', /Mean blind score.*\n\| £ per accepted task .*\n\| Accepted tasks per 5-hour window /.test(p1.rep), true);
t('AC2 the conversion names the rate and its date', p1.rep.includes('- Anthropic Max (opus): 100 USD a month = £80.00 at 0.8 GBP per USD, rate read 2026-11-01; price read 2026-11-01 from https://example.com/max.'), true);
t('AC4 a stale plan is flagged in the prices too', p1.rep.includes('- Go Plus (sonnet): 40 USD a month = £32.00 at 0.8 GBP per USD, rate read 2026-11-01; price read 2026-09-01 from https://example.com/go (stale: price read 2026-09-01, 70 days ago).'), true);
const yen = priced({ ...plansTable, plans: [{ ...plansTable.plans[0], currency: 'JPY' }, plansTable.plans[1]] }, 'yen');
t('AC2 a price with no rate is not priced, never a guess', yen.perTask.split(' / ')[0], `${NOT_PRICED}: no JPY rate in the plan table`);
t('AC2 and the prices say so', yen.rep.includes('- Anthropic Max (opus): 100 JPY a month, not priced: the plan table has no JPY rate; price read 2026-11-01'), true);
const gbp = priced({ rates: [], plans: [{ ...plansTable.plans[0], currency: 'GBP', price: 90 }] }, 'gbp');
t('a price in £ needs no rate', gbp.perTask.split(' / ')[0].startsWith('£0.62 (£90.00 a month'), true);
t('AC3 an arm with no plan is not priced', gbp.perTask.split(' / ')[1], `${NOT_PRICED}: no plan serves this arm`);
t('AC3 its 5-hour figure too', gbp.perWindow.split(' / ')[1], `${NOT_PRICED}: no plan serves this arm`);
t('AC3 the report names the missing plan', gbp.rep.includes(`- sonnet: ${NOT_PRICED}: no plan in ${join(dir, 'gbp.json')} serves it.`), true);
const fresh = priced({ ...plansTable, plans: [plansTable.plans[0], { ...plansTable.plans[1], read: '2026-10-10' }] }, 'fresh');
t('AC4 a plan 31 days old is not stale', fresh.perTask.includes('stale'), false);
const noTable = renderReport({ out: 'x', run: loadRun(twoArms.out), joined: null, baseline: { ok: false, why: 'x', path: 'p' }, plans: loadPlans(join(dir, 'none.json')) }).text;
t('no plan table: every value figure is not priced, and the report says why', noTable.includes(`| £ per accepted task | ${NO_BASELINE} | ${NOT_PRICED}: no plan table | ${NOT_PRICED}: no plan table |`)
  && noTable.includes(`Value figures read "${NOT_PRICED}": there is no plan table at ${join(dir, 'none.json')}.`), true);
const badPlan = plansFile('bad', { plans: [{ ...plansTable.plans[0], windows: [{ hours: 5 }] }] });
t('a plan row it cannot use is named, not skipped', armValue({ arm: 'opus', accepted: 1, acceptedQuota: [] }, badPlan, NOW).perTask, `${NOT_PRICED}: Anthropic Max: opus: its window {"hours":5} needs hours, size and unit`);
const go = plansFile('go', plansTable);
t('a served model matches the arm\'s model, any case', planFor(go, { arm: 'k', model: 'KIMI' })?.plan.plan, 'Plus');
const kimi = armValue({ arm: 'k', model: 'kimi', accepted: 2, acceptedQuota: [{ points: 2 }, { points: 9 }] }, go, NOW);
t('a usd window with no allowance recorded is not measured, and says so', kimi.perWindow, 'not measured: no accepted run recorded its allowance in usd');
t('nor is its £ per accepted task', kimi.perTask, 'not measured: no accepted run recorded its allowance in usd');
// A Go model's runs record both a weekly share (points) and the dollars counted (allowance): the
// monthly usd limit binds, at $60 ÷ $1 a task, not the weekly share's 2.17 times as many tasks.
const goMonthly = plansFile('go-monthly', { ...plansTable, plans: [{ ...plansTable.plans[1], read: '2026-11-01',
  windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }, { name: 'weekly', hours: 168, size: 100, unit: WEEKLY_POINTS }] }] });
const goRun = (allowance) => ({ points: Math.round((allowance / 30) * 1000) / 10, allowance });
const goValue = armValue({ arm: 'k', model: 'kimi', accepted: 2, acceptedQuota: [goRun(0.5), goRun(1.5)] }, goMonthly, NOW);
t('DS-1200 a Go model\'s £ per accepted task is bound by its monthly usd limit', goValue.perTask, '£0.53 (£32.00 a month ÷ 60.9 task(s), bound by the monthly window)');
const unit = plansFile('unit', { ...plansTable, plans: [{ ...plansTable.plans[1], windows: [{ name: '5-hour', hours: 5, size: 12, unit: 'requests' }] }] });
t('a window in a unit the bench does not record is not measured, and says so',
  armValue({ arm: 'k', model: 'kimi', accepted: 1, acceptedQuota: [{ points: 2 }] }, unit, NOW).perWindow, `not measured: the bench records use only in ${WEEKLY_POINTS} or usd, not requests`);
const unmeasured = armValue({ arm: 'opus', accepted: 1, acceptedQuota: [{ account: 'ben', points: null }] }, go, NOW);
t('a use never recorded in the window\'s unit is not measured', unmeasured.perWindow, `not measured: no accepted run recorded its use in ${WEEKLY_POINTS}`);

// AC4: no baseline report.
rmSync(join(twoArms.out, 'phase0-baseline.txt'));
const run2 = loadRun(twoArms.out);
const none = renderReport({ out: twoArms.out, run: run2, joined: null, baseline: loadBaseline(join(twoArms.out, 'phase0-baseline.txt')) }).text;
const baseCol = none.split('## Arms')[1].split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Figure')).map((l) => l.split(' | ')[1]);
t('AC4 every baseline cell reads "no baseline"', baseCol.length > 5 && baseCol.every((c) => c === NO_BASELINE), true);
t('AC4 and the report says how to produce one', none.includes(`node ~/.claude/desk/bin/phase0-report.mjs --days 7 > ${join(twoArms.out, 'phase0-baseline.txt')}`), true);
writeFileSync(join(dir, 'not-a-baseline.txt'), 'something else\n');
const bad = loadBaseline(join(dir, 'not-a-baseline.txt'));
t('AC4 a file that is not a baseline is no baseline', !bad.ok && /is not a Phase 0 baseline report/.test(bad.why), true);

// AC6: scores not joined yet.
t('AC6 the score reads "not scored"', none.split('\n').find((l) => l.startsWith('| Mean blind score')), `| Mean blind score (1 to 5) | ${NO_BASELINE} | ${NOT_SCORED} | ${NOT_SCORED} |`);
t('AC6 and the report says how to score', /Blind scores: not scored\. Score the sheets/.test(none), true);
t('an arm with no joined scores is not scored', renderReport({ out: 'x', run: run2, joined: { arms: { opus: { scores: [{ task: 't1', score: 2 }] } } }, baseline: { ok: false, why: 'x', path: 'p' } })
  .text.split('\n').find((l) => l.startsWith('| Mean blind score')).endsWith(`| ${NOT_SCORED} |`), true);

// AC5: the cap stopped some runs before they ran.
const capped = benchOut('capped', {
  c1: { a: { status: 'accepted', tokens: tok(1, 2, 3, 4), quota: q('ben', 1) }, b: { status: 'accepted', tokens: tok(1, 2, 3, 4), quota: q('ben', 1) } },
  c2: { a: { status: 'rejected', tokens: tok(1, 2, 3, 4), quota: q('ben', 1) }, b: 'not run' },
  c3: { a: 'not run', b: 'not run' },
});
r = run('--tasks', capped.set);
t('AC5 the report runs', r.status, 0);
const c = readFileSync(join(capped.out, 'report.md'), 'utf8');
t('AC5 each run not made is listed as not run', ['- c2 (b): stopped: the cap was reached', '- c3 (a): stopped', '- c3 (b): stopped'].every((x) => c.includes(x)), true);
t('AC5 the task table shows it', c.includes('| c2 | rejected | not run |'), true);
t('AC5 no table puts the arms side by side', c.includes('| Figure | Phase 0 baseline | a | b |'), false);
t('AC5 and the report says why', c.includes('No comparison between arms: they did not run the same tasks (a ran 2, b ran 1)'), true);
t('AC5 each arm still stands beside the baseline', c.includes('### a') && c.includes('| Figure | Phase 0 baseline | a |') && c.includes('| Figure | Phase 0 baseline | b |'), true);
const sameSkip = benchOut('same-skip', { s1: { a: { status: 'accepted', tokens: tok(1, 1, 1, 1) }, b: { status: 'failed', tokens: null } }, s2: { a: 'not run', b: 'not run' } });
t('arms that ran the same tasks are compared, a failed run included', renderReport({ out: 'x', run: loadRun(sameSkip.out), joined: null, baseline: { ok: false, why: 'x', path: 'p' } }).compared, true);

// DS-547: each arm's pass rate on the checks each task's PR added or changed, beside accepted.
const OLD_SET = 'the task set records no added checks for them; refreeze it with bench-build.mjs --rewrite';
t('DS-547 AC5 a set frozen before added checks reads not available, not a failure',
  row('Checks the PR added or changed, passed').slice(1).join(' / '), `${NOT_AVAILABLE} for 4 task(s): ${OLD_SET} / ${NOT_AVAILABLE} for 4 task(s): ${OLD_SET}`);
const added = (passed) => ({ passed, of: 3 });
const pr = benchOut('checks', {
  k1: { a: { status: 'accepted', added_checks: added(3) }, b: { status: 'rejected', added_checks: added(2) } },
  k2: { a: { status: 'rejected' }, b: { status: 'accepted', added_checks: added(3) } },
  k3: { a: { status: 'failed', why: 'the hidden tests did not finish', added_checks: { passed: null, of: 3, why: 'the hidden tests did not finish' } }, b: { status: 'accepted', added_checks: added(3) } },
  k4: { a: { status: 'accepted' }, b: { status: 'accepted' } },
});
const three = { checks: ['one', 'two', 'three'].map((n) => ({ file: 'tests/test_w.mjs', suite: 'widgets', name: n, pattern: n })) };
writeFileSync(pr.set, JSON.stringify({ tasks: ['k1', 'k2', 'k3', 'k4'].map((id) => ({ id, prompt: id, ...(id === 'k4' ? {} : { added_checks: three }) })) }));
// k2's a run predates the figure: its result.json has none, so it is read off its test output.
writeFileSync(join(pr.out, 'runs', 'k2.a.k', 'test-output.log'), "$ bash tests/run.sh 'tests/test_w.mjs'\n\n== widgets\nok: 2\nexit 1\nFAIL two: 1 (want 2)\n\nFAILURES above (2 checks passed)\n\nexit 1\n");
r = run('--tasks', pr.set);
t('DS-547 the report runs', r.status, 0);
const prText = readFileSync(join(pr.out, 'report.md'), 'utf8');
const prRow = prText.split('\n').find((l) => l.startsWith('| Checks the PR added or changed, passed |'))?.split(' | ').slice(2).map((c) => c.replace(/ \|$/, ''));
t('DS-547 AC4 each arm\'s added-checks pass rate, a failed run not measured and an old task not available', prRow?.join(' / '),
  `5 of 6 (83%) over 2 task(s); ${NOT_AVAILABLE} for 1 task(s): ${OLD_SET}; not measured for 1 run(s) whose hidden tests did not finish / 8 of 9 (89%) over 3 task(s); ${NOT_AVAILABLE} for 1 task(s): ${OLD_SET}`);
t('DS-547 AC4 it sits beside tasks accepted', /\| Tasks accepted, of tasks run \|.*\n\| Checks the PR added or changed, passed \|/.test(prText), true);
t('DS-547 AC2 a run passing two of three shows it in the task table', prText.includes('| k1 | accepted (3 of 3 added checks) | rejected (2 of 3 added checks) |'), true);
t('DS-547 an older run is counted from its test output', prText.includes('| k2 | rejected (2 of 3 added checks) |'), true);
t('DS-547 AC3 a timed-out run is not measured, never 0', prText.includes('| k3 | failed | accepted (3 of 3 added checks) |'), true);
t('DS-547 AC3 a failed run is not measured even with its figure recorded', runChecks(three, 'failed', { added_checks: added(0) }, null).state, 'failed');
t('DS-547 an arm with only failed runs is not measured, never 0', checksCell({ checks: { passed: 0, of: 0, tasks: 0, old: 0, unmatched: 0, failed: 2 } }), 'not measured for 2 run(s) whose hidden tests did not finish');
t('DS-547 a task whose checks could not be matched is not measured', runChecks({ checks: [], why: 'x' }, 'accepted', null, null).state, 'unmatched');
t('DS-547 AC3 a rejected run whose check suite crashed reads as not finished, not unmatched',
  runChecks(three, 'rejected', { added_checks: { passed: null, of: 3, why: 'the hidden tests did not finish: suite widgets crashed' } }, null).state, 'failed');

// DS-2065: a run on calibrated tasks says which version it ran, whether the bench can judge on it, and
// leaves the results file the levers gate reads as it was.
const onSet = (name, scored, set, short = 0) => {
  const b2 = benchOut(name, Object.fromEntries(Array.from({ length: scored + short }, (_, i) => [`s${i}`, {
    opus: { status: 'accepted', model: 'opus', tokens: tok(1, 1, 1, 1) }, sonnet: i < scored ? { status: 'rejected', model: 'sonnet', tokens: tok(1, 1, 1, 1) } : { status: 'failed', why: 'timed out' } }])));
  const file = join(b2.out, 'run.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), set }));
  const before = readFileSync(join(USAGE, 'bench-results.jsonl'), 'utf8');
  const ran = run('--tasks', b2.set);
  return { text: ran.stdout, same: ran.status === 0 && readFileSync(join(USAGE, 'bench-results.jsonl'), 'utf8') === before };
};
const enough = onSet('set-20', 20, { version: 3, digest: 'abc', tasks: 20 });
t('DS-2065 AC4 the report names the one version every arm ran', enough.text.includes('Calibrated set v3 (abc), 20 task(s), the same version for every arm.'), true);
t('DS-2065 AC3 twenty tasks are enough to judge', enough.text.includes('cannot judge'), false);
t('DS-2065 AC5 its figures are not added to the results the gate reads', enough.same, true);
t('DS-2065 AC3 nineteen are not, and the report says so', onSet('set-19', 19, { version: 3, digest: 'abc', tasks: 19 }).text.includes('The bench cannot judge: 19 task(s) remain in this set, and a comparison needs at least 20.'), true);
t('DS-2065 AC3 nor are twenty where one arm failed one', onSet('set-short', 19, { version: 3, digest: 'abc', tasks: 20 }, 1).text.includes('The bench cannot judge yet: 19 of 20 tasks were scored on every arm'), true);
const cal = onSet('set-cal', 1, { calibration: true });
t('DS-2065 AC5 a calibration run\'s report adds nothing either, and says what it is', `${cal.same} ${cal.text.includes('A calibration run: its arms are tries of one model')}`, 'true true');

t('no --tasks refuses', /--tasks is required/.test(run().stderr), true);
t('no run.json refuses, naming it', /cannot read the bench run/.test(run('--tasks', join(dir, 'nowhere', 'tasks.json')).stderr), true);
t('nothing is written beside a missing run', existsSync(join(dir, 'nowhere')), false);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench report checks passed');
