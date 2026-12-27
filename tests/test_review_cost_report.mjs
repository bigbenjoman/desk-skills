// suite: weekly review cost report (what review runs cost one week against another, like for like)
// layer: L2
// covers: desk/bin/review-cost-report.mjs desk/bin/duplicate-rounds.mjs desk/bin/usage-ledger.mjs
// The comparison in process on fixture ledger lines, then the CLI on a scratch HOME: a ledger, a repo's
// recorded rounds and a git checkout holding the reviewed commits.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprintOf } from '../desk/bin/findings.mjs';
import { BANDS, MIN_RUNS, bandOf, changedLines, compareWeeks, measure, reading, reportText, reviewRuns, weeksFrom } from '../desk/bin/review-cost-report.mjs';
import { weekTo } from '../desk/bin/usage-week.mjs';
import { scratch } from './scratch.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'review-cost-report.mjs');
let fails = 0;
const j = JSON.stringify;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'NOT OK'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const weeks = [weekTo('2026-11-14'), weekTo('2026-11-21')];
const BEFORE = '2026-11-10T12:00:00.000Z', AFTER = '2026-11-18T12:00:00.000Z';
const OPUS = 'claude-opus-5-6';
const seat = (writes, o = {}) => ({ role: 'correctness', input: 102000 + writes, output: 1000, cache_write: writes, cache_write_1h: 0, cache_read: 100000, tool_calls: 9, model: OPUS, ...o });
const oldSeat = { role: 'correctness', input: 150000, output: 1000 };
let id = 0;
// `n` ledger lines ended at `at`, each one session that ran one review with `seats`.
const lines = (n, at, seats, o = {}) => Array.from({ length: n }, () => ({ repo: 'acme__app', ticket: 'A-1', start_stage: '4b', login: 'work', effort: 'high', ended_at: at, seats: seats.map((s) => ({ review: `run-${id}`, ...s })), n: id++, ...o }));
const compared = (ls, sizeOf = () => 50) => compareWeeks({ runs: reviewRuns(ls), weeks, sizeOf });
const only = (c) => { if (c.groups.length !== 1) throw new Error(`${c.groups.length} groups, not 1`); return c.groups[0]; };
const row = (c) => reportText({ c, weeks }).split('\n').find((l) => l.startsWith('  acme__app')).trim().split(/ {2,}/).join('|');

// ---- what one run costs
const near = (x) => (x == null ? null : Math.round(x * 1e6) / 1e6);
t('a run is its seats\' tokens at list prices: fresh input, 5-minute writes, reads and output', near(measure({ seats: [seat(48000)] }).usd), 0.288);
t('writes kept for an hour cost more', near(measure({ seats: [seat(48000, { cache_write_1h: 48000 })] }).usd), 0.432);
t('a run sums its Claude seats, the Codex one left out', j([near(measure({ seats: [seat(48000), seat(48000, { role: 'tests' }), { role: 'codex', input: 9e6, output: 9e6 }] }).usd), measure({ seats: [seat(1), seat(2)] }).writes]), j([0.576, 3]));
t('a run with one seat it cannot price is not measured, never the sum of the rest', j([seat(1, { model: 'kimi-k3.1-pro' }), seat(1, { model: null }), seat(1, { model: 'claude-haiku-5-5' }), oldSeat].map((s) => measure({ seats: [seat(48000), s] }).usd)), j([null, null, null, null]));
t('nor is one with only a Codex seat', measure({ seats: [{ role: 'codex', input: 5, output: 5 }] }).usd, null);
t('a run\'s model is every model its Claude seats name', measure({ seats: [seat(1, { model: 'claude-sonnet-5-6' }), seat(1), seat(1)] }).model, `${OPUS} + claude-sonnet-5-6`);
const split = reviewRuns([...lines(1, BEFORE, [{ ...seat(10), review: 'one' }]), ...lines(1, AFTER, [{ ...seat(20, { role: 'tests' }), review: 'one' }], { start_stage: 'resume' })]);
t('a review two sessions ran is one run, on the day the last ended', j(split.map((r) => [r.seats.length, r.stage, new Date(r.at).toISOString()])), j([[2, '4b', AFTER]]));

// ---- AC3, AC6: a known rise, and no change
const rise = compared([...lines(20, BEFORE, [seat(48000)]), ...lines(25, AFTER, [seat(111000)])]);
t('AC6 a known rise is reported as one, with both weeks\' runs, cost and cache writes (AC3)', row(rise),
  `acme__app|4b|${OPUS}|work|high|under 100|20/20|25/25|$0.29|$0.60|48,000|111,000|cost up 109%, cache writes up 131%`);
t('AC6 a fall is reported as one', reading(only(compared([...lines(20, BEFORE, [seat(111000)]), ...lines(20, AFTER, [seat(48000)])]))), 'cost down 52%, cache writes down 57%');
t('AC6 no change is reported as none', reading(only(compared([...lines(20, BEFORE, [seat(48000)]), ...lines(20, AFTER, [seat(48000)])]))), 'cost unchanged, cache writes unchanged');
t('cache writes that began in the later week are no percentage', reading(only(compared([...lines(20, BEFORE, [seat(0)]), ...lines(20, AFTER, [seat(48000)])]))), 'cost up 500%, cache writes up from 0');
const base = lines(1, BEFORE, [seat(1)]);
const others = [{ repo: 'acme__web' }, { start_stage: '7' }, { login: 'home' }, { effort: 'max' }].flatMap((o) => lines(1, BEFORE, [seat(1)], o));
t('AC3 runs that differ in repo, starting stage, login, effort or model are never in one group', compared([...base, ...others, ...lines(1, BEFORE, [seat(1, { model: 'claude-opus-5-5' })])]).groups.length, 6);
const bySize = compared([1, 2, 3, 4, 5].flatMap(() => lines(1, BEFORE, [seat(1)])), ((sizes) => () => sizes.shift())([1000, 99, null, 999, 100]));
t('AC3 nor in changed-line band, listed smallest first', j(bySize.groups.map((g) => g.band)), j(['under 100', '100-399', '400-999', '1000 and over', 'unknown']));
t('each band stops short of the next', j([0, 99, 100, 399, 400, 999, 1000, 1e6].map((n) => BANDS.findIndex(([name]) => name === bandOf(n)))), j([0, 0, 1, 1, 2, 2, 3, 3]));
t('a run outside both weeks is in neither', compared(lines(3, '2026-11-22T00:00:00.000Z', [seat(1)])).groups.length, 0);

// ---- AC5, AC6: few runs, and missing data
const few = compared([...lines(20, BEFORE, [seat(48000)]), ...lines(19, AFTER, [seat(111000)])]);
t('AC5 a group under 20 measured runs in either week is too few to compare, its figures still shown', row(few), `acme__app|4b|${OPUS}|work|high|under 100|20/20|19/19|$0.29|$0.60|48,000|111,000|too few to compare`);
t('AC5 so is one with 20 runs of which 19 were measured', only(compared([...lines(20, BEFORE, [seat(1)]), ...lines(19, AFTER, [seat(1)]), ...lines(1, AFTER, [seat(1), seat(1, { cache_write: null })])])).few, true);
t('AC5 a group seen in one week only is too, the other week blank', row(compared(lines(20, AFTER, [seat(48000)]))), `acme__app|4b|${OPUS}|work|high|under 100|0/0|20/20|-|$0.29|-|48,000|too few to compare`);
t('the floor is 20', MIN_RUNS, 20);
const missing = compared([...lines(30, BEFORE, [oldSeat]), ...lines(30, AFTER, [oldSeat])]);
t('AC6 runs recorded with no cache figures are not recorded, never $0', row(missing), 'acme__app|4b|not recorded|work|high|under 100|0/30|0/30|not recorded|not recorded|not recorded|not recorded|too few to compare, cost not recorded');
t('AC6 and the report counts them and says why', /cost measured: 0 of 60 \(0%\) runs; 60 recorded before cache figures were kept/.test(reportText({ c: missing, weeks })), true);
t('a group of unknown effort is not compared', reading(only(compared([...lines(20, BEFORE, [seat(1)], { effort: null }), ...lines(20, AFTER, [seat(1)], { effort: null })]))), 'not compared: effort unknown');

// ---- AC4: runs with no diff
const unsized = compared([...lines(20, BEFORE, [seat(48000)]), ...lines(20, AFTER, [seat(111000)])], () => null);
t('AC4 runs whose diff is not found are of unknown size and not compared', j([only(unsized).band, reading(only(unsized))]), j(['unknown', 'not compared: size unknown']));
const half = reportText({ c: compared([...lines(4, BEFORE, [seat(1)]), ...lines(4, AFTER, [seat(1)])], ((n) => () => (n++ < 3 ? 10 : null))(0)), weeks });
t('AC4 the share matched is printed, for each week', /size matched to a diff: 3 of 8 \(38%\) runs, 3 of 4 \(75%\) before and 0 of 4 \(0%\) after/.test(half), true);
t('no run in either week says so', reportText({ c: compared([]), weeks }).split('\n')[1], '  no review run recorded in either week');

// ---- the weeks asked for
const NOW = Date.parse('2026-11-22T09:00:00Z');
const named = (args) => { try { return weeksFrom(args, NOW).map((w) => w.days.at(-1)).join(); } catch (e) { return e.message.split(':')[0]; } };
t('AC3 the last seven full days against the seven before', named([]), '2026-11-14,2026-11-21');
t('a week given is set against the one before it, or another', j([named(['--week', '2026-11-20']), named(['--week', '2026-11-20', '--against', '2026-10-01'])]), j(['2026-11-13,2026-11-20', '2026-10-01,2026-11-20']));
t('AC3 a week not over is refused', named(['--week', '2026-11-22']), 'the week to 2026-11-22 is not over yet (UTC)');
t('two weeks that overlap are refused', named(['--week', '2026-11-20', '--against', '2026-11-14']), 'the week to 2026-11-14 is not before the week to 2026-11-20');
t('anything else is a usage error', j([['--week'], ['--days', '7'], ['--week', 'x'], ['--week', '2026-11-20', '--week', '2026-11-19']].map(named)), j(Array(4).fill('usage')));

// ---- the CLI: the ledger, the recorded rounds and the checkout
const T = scratch('review-cost-');
const HOME = join(T, 'home'), REPO = join(T, 'app');
const put = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const jsonl = (rows) => rows.map((r) => `${j(r)}\n`).join('');
const env = { ...process.env, HOME, DESK_CONFIG_ROOT: join(T, 'config'), GIT_CONFIG_GLOBAL: '/dev/null' };
for (const k of Object.keys(env)) if (/^(DESK_(?!CONFIG_ROOT$)|AUTOPILOT_|GIT_DIR$|GIT_WORK_TREE$)/.test(k)) delete env[k];
mkdirSync(REPO, { recursive: true });
const git = (...args) => execFileSync('git', ['-C', REPO, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env, encoding: 'utf8' }).trim();
const commit = (file, n) => { put(join(REPO, file), 'x\n'.repeat(n)); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
git('init', '-q', '-b', 'main');
commit('a.txt', 10);
git('checkout', '-qb', 'work');
const head = commit('b.txt', 150);
git('checkout', '-q', 'main');
const baseSha = commit('c.txt', 5000); // the base moved on: no part of the PR
t('AC4 a PR\'s size is its own changed lines, not its base\'s', changedLines(REPO, baseSha, head), 150);
t('AC4 a commit the checkout does not have gives no size, nor does a value that is no commit', j([changedLines(REPO, baseSha, 'f'.repeat(40)), changedLines(REPO, '--output=x', head), changedLines(null, baseSha, head)]), j([null, null, null]));

put(join(T, 'config', 'repos', 'acme__app', 'config.md'), `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/app\` |\n| Default branch | \`main\` |\n\n## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${REPO}\` |\n`);
const ledger = [...lines(20, BEFORE, [seat(48000)]), ...lines(21, AFTER, [seat(111000)])].map(({ n, ...l }) => ({ v: 1, id: `l${n}`, at: l.ended_at, run: `s${n}@x`, session: `s${n}`, ...l }));
put(join(HOME, '.desk-autopilot', 'costs', 'usage.jsonl'), jsonl(ledger));
// Every review's round but the last one's, which was recorded with no fingerprint, and one the ledger has no seat of.
const roundOf = (l, i) => ({ ticket: 'A-1', round: i + 1, reviewer: 'pr', head, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, refuter_vendor: null, review_run: l.seats[0].review, at: l.at,
  ...(i < ledger.length - 1 ? { fingerprint: fingerprintOf({ head, base_sha: baseSha }, l.at) } : {}) });
put(join(HOME, '.desk-autopilot', 'acme__app', 'workers', 'A-1.findings.jsonl'), jsonl([...ledger.map(roundOf), roundOf({ seats: [{ review: 'lost' }], at: AFTER }, 60)]));
const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
const run = cli('--week', '2026-11-21', '--against', '2026-11-14');
t('the CLI exits 0', j([run.status, run.stderr]), j([0, '']));
t('AC3 it compares the ledger\'s runs, each sized from its recorded head and base', run.stdout.split('\n').filter((l) => l.startsWith('  acme__app')).map((l) => l.trim().split(/ {2,}/).join('|')).join('\n'),
  [`acme__app|4b|${OPUS}|work|high|100-399|20/20|20/20|$0.29|$0.60|48,000|111,000|cost up 109%, cache writes up 131%`,
    `acme__app|4b|${OPUS}|work|high|unknown|0/0|1/1|-|$0.60|-|111,000|too few to compare`].join('\n'));
t('AC4 it prints the share matched, and the round with no seat on the ledger', j([/size matched to a diff: 40 of 41 \(98%\) runs/.test(run.stdout), /1 review round recorded in these weeks with no seat tokens/.test(run.stdout)]), j([true, true]));
t('the CLI refuses a bad argument', cli('--weeks', '2').status, 2);

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall checks passed');
