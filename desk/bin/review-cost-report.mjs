#!/usr/bin/env node
// What a desk-review run cost in one week against another, like for like: the same repo, starting stage,
// model, login, effort and size of PR.
//
//   node review-cost-report.mjs [--week <last day>] [--against <last day>]
//
// Each week is seven UTC days ending on the day given (YYYY-MM-DD) and must be over. --week is the seven days
// to yesterday unless given, and --against the seven days before it.
//
// A run is one review (desk-review's <run> id) on the usage ledger's session lines, on the day its session
// ended, with that session's starting stage, login and effort. Its cost is its Claude seats' recorded tokens
// (seat-usage.mjs) at list prices (worker-cost.mjs MODEL_PRICES), never its session's dollars, which can hold
// the ticket's implementation too. A run is measured only where every Claude seat of it can be priced, and is
// counted apart where not, never as 0. Its size is the changed lines of the whole PR it reviewed: from the
// merge base of the recorded head and base commit to that head, in the repo's main checkout. A run with no
// recorded round, or whose commits are gone, is of unknown size.
//
// It reports and never alerts: how far a week moves with nothing changed is not known, so a change is given as
// it is. Its figures are the ledger's, so they stay on this computer (usage-ledger.mjs). Read-only.
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { allBatches } from './batches.mjs';
import { table, tokens, usd, usdAt } from './cache-report.mjs';
import { addDays } from './day-keys.mjs';
import { configuredRepos, repoDirs } from './desk-env.mjs';
import { recordedRounds } from './duplicate-rounds.mjs';
import { readLines, readUsageLog } from './usage-ledger.mjs';
import { weekTo } from './usage-week.mjs';
import { MODEL_PRICES, modelFamily } from './worker-cost.mjs';

export const MIN_RUNS = 20;
// The changed-line bands: each one's name and the count it stops short of.
export const BANDS = [['under 100', 100], ['100-399', 400], ['400-999', 1000], ['1000 and over', Infinity]];
export const UNKNOWN_SIZE = 'unknown';
export const bandOf = (lines) => (lines == null ? UNKNOWN_SIZE : BANDS.find(([, to]) => lines < to)[0]);

const NOT_RECORDED = 'not recorded';
const DIMS = ['repo', 'stage', 'model', 'login', 'effort', 'band'];

// Each review on ledger `lines` (readLines'), its seats from every session that ran some of it.
//   -> [{ repo, review, at, stage, login, effort, seats }], `at` when the last of those sessions ended, epoch ms
export function reviewRuns(lines) {
  const runs = new Map();
  for (const l of lines) for (const { review, ...seat } of l.seats ?? []) {
    const k = `${l.repo}\0${review}`;
    // A line with no login's name ran on the default one, as the ledger's roll-up counts it.
    const r = runs.get(k) ?? { repo: l.repo, review, at: 0, stage: l.start_stage ?? NOT_RECORDED, login: l.login ?? 'default', effort: l.effort ?? NOT_RECORDED, seats: [] };
    r.at = Math.max(r.at, Date.parse(l.ended_at ?? l.at));
    r.seats.push(seat);
    runs.set(k, r);
  }
  return [...runs.values()];
}

// A seat's dollars, or null on a model with no list price, or one priced by each request's size (Haiku),
// which a seat's totals do not give.
function seatUsd(s) {
  const p = MODEL_PRICES[modelFamily(s.model)];
  if (!p || p.over) return null;
  return usdAt(p, { uncached: s.input - s.cache_write - s.cache_read, w1h: s.cache_write_1h, w5m: s.cache_write - s.cache_write_1h, read: s.cache_read, output: s.output }).total;
}

// What a run cost.  -> { model, usd, writes, why }, usd and writes null with `why` where it is not measured
export function measure({ seats }) {
  const claude = seats.filter((s) => s.role !== 'codex');
  const model = [...new Set(claude.map((s) => s.model).filter(Boolean))].sort().join(' + ') || NOT_RECORDED;
  const none = (why) => ({ model, usd: null, writes: null, why });
  if (!claude.length) return none('with only a Codex seat recorded');
  if (claude.some((s) => !Number.isInteger(s.cache_write))) return none('recorded before cache figures were kept');
  const each = claude.map(seatUsd);
  if (each.includes(null)) return none('with a seat on no single model with a flat list price');
  return { model, usd: each.reduce((a, b) => a + b, 0), writes: claude.reduce((n, s) => n + s.cache_write, 0), why: null };
}

// The two `weeks` ([before, after], usage-week.mjs weekTo's) of `runs` (reviewRuns') compared, `sizeOf(run)` the
// changed lines a run reviewed or null.
//   -> { groups: [{ repo, stage, model, login, effort, band, sides: [side, side], few, unknown }], sides, unmeasured }
//   side        { runs, measured, sized, usd, writes }, usd and writes summed over the measured runs
//   few         whether either week has under MIN_RUNS measured runs
//   unknown     the dimensions the group's runs do not record, which may differ between its weeks unseen
//   unmeasured  Map(why -> runs)
export function compareWeeks({ runs, weeks, sizeOf }) {
  const side = () => ({ runs: 0, measured: 0, sized: 0, usd: 0, writes: 0 });
  const groups = new Map();
  const sides = [side(), side()];
  const unmeasured = new Map();
  for (const r of runs) {
    const i = weeks.findIndex((w) => r.at >= w.from && r.at < w.to);
    if (i < 0) continue;
    const { model, usd: cost, writes, why } = measure(r);
    const size = sizeOf(r);
    const dims = { repo: r.repo, stage: r.stage, model, login: r.login, effort: r.effort, band: bandOf(size) };
    const k = JSON.stringify(dims);
    if (!groups.has(k)) groups.set(k, { ...dims, sides: [side(), side()] });
    for (const s of [groups.get(k).sides[i], sides[i]]) {
      s.runs += 1;
      if (size != null) s.sized += 1;
      if (why == null) { s.measured += 1; s.usd += cost; s.writes += writes; }
    }
    if (why != null) unmeasured.set(why, (unmeasured.get(why) ?? 0) + 1);
  }
  const bands = [...BANDS.map(([name]) => name), UNKNOWN_SIZE];
  const order = (a, b) => DIMS.slice(0, -1).map((d) => String(a[d]).localeCompare(String(b[d]))).find(Boolean) || bands.indexOf(a.band) - bands.indexOf(b.band);
  return { sides, unmeasured, groups: [...groups.values()].sort(order).map((g) => ({ ...g, few: g.sides.some((s) => s.measured < MIN_RUNS),
    unknown: [...DIMS.filter((d) => g[d] === NOT_RECORDED), ...(g.band === UNKNOWN_SIZE ? ['size'] : [])] })) };
}

const per = (s, k) => s[k] / s.measured;
// How `after` stands to `before`, to the whole percent.
function moved(before, after) {
  if (before === 0) return after === 0 ? 'unchanged' : 'up from 0';
  const pct = Math.round(100 * (after / before - 1));
  return pct === 0 ? 'unchanged' : `${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}%`;
}
export function reading(g) {
  if (g.few) return `too few to compare${g.sides.some((s) => s.runs && !s.measured) ? ', cost not recorded' : ''}`;
  if (g.unknown.length) return `not compared: ${g.unknown.join(' and ')} unknown`;
  const [b, a] = g.sides;
  return `cost ${moved(per(b, 'usd'), per(a, 'usd'))}, cache writes ${moved(per(b, 'writes'), per(a, 'writes'))}`;
}

const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const share = (n, of) => `${n} of ${of}${of ? ` (${Math.round((100 * n) / of)}%)` : ''}`;
const cell = (s, k, show) => (s.measured ? show(per(s, k)) : s.runs ? NOT_RECORDED : '-');

// The report, for the terminal. `c` is compareWeeks', `unlisted` the review rounds recorded in either week
// that the ledger holds no seat of.
export function reportText({ c, weeks, unlisted = 0 }) {
  const name = (w) => `${w.days[0]}..${w.days.at(-1)}`;
  const [b, a] = c.sides;
  const all = b.runs + a.runs;
  const lost = unlisted ? [`  ${count(unlisted, 'review round')} recorded in these weeks with no seat tokens on the usage ledger, in no figure here`] : [];
  const head = `REVIEW COST ${name(weeks[0])} (before) against ${name(weeks[1])} (after), UTC, each review on the day its session ended`;
  if (!all) return [head, '  no review run recorded in either week', ...lost].join('\n');
  const rows = c.groups.map((g) => [...DIMS.map((d) => g[d]), ...g.sides.map((s) => `${s.measured}/${s.runs}`),
    ...g.sides.map((s) => cell(s, 'usd', usd)), ...g.sides.map((s) => cell(s, 'writes', tokens)), reading(g)]);
  return [head,
    ...table(['repo', 'stage', 'model', 'login', 'effort', 'changed lines', 'runs before', 'runs after', '$/run before', '$/run after', 'cache writes/run before', 'cache writes/run after', 'reading'], rows),
    `  size matched to a diff: ${share(b.sized + a.sized, all)} runs, ${share(b.sized, b.runs)} before and ${share(a.sized, a.runs)} after; the rest are of unknown size`,
    `  cost measured: ${share(b.measured + a.measured, all)} runs${[...c.unmeasured].map(([why, n]) => `; ${n} ${why}`).join('')}`,
    ...lost,
    `  runs are measured/all; $ and cache writes are per measured run. Under ${MIN_RUNS} measured in either week is too few to compare.`,
    '  $ is the Claude seats\' tokens at the list prices of their model family\'s current model. It leaves out the Codex seat, the refuter, the session that ran the review and its fixes, and part of the output, which a worker\'s log counts early.',
    '  changed lines are the whole PR\'s at the reviewed head, so a re-review of one fix counts under its PR\'s size. The normal week-to-week spread is not known, so a change is not yet a finding.',
  ].join('\n');
}

const SHA = /^[0-9a-f]{7,40}$/;
// The lines added and removed from the merge base of `base` and `head` to `head` in the checkout at `root`, or
// null where git cannot tell.
export function changedLines(root, base, head) {
  if (!root || !SHA.test(base ?? '') || !SHA.test(head ?? '')) return null;
  const r = spawnSync('git', ['-C', root, 'diff', '--shortstat', `${base}...${head}`], { encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) return null;
  return [...r.stdout.matchAll(/(\d+) (?:insertion|deletion)/g)].reduce((n, m) => n + Number(m[1]), 0);
}

// Each configured repo's checkout and its recorded rounds by review id.  -> Map(repo -> { root, rounds })
function reposReviewed() {
  return new Map(configuredRepos().map(({ slug }) => [slug, { root: repoDirs(slug).root,
    rounds: new Map([...recordedRounds(allBatches(slug)).values()].flatMap(({ rows }) => rows).filter((l) => l.review_run).map((l) => [l.review_run, l])) }]));
}

const USAGE = 'usage: review-cost-report.mjs [--week <YYYY-MM-DD, its last day>] [--against <YYYY-MM-DD, its last day>]';
// The two weeks the arguments name, [before, after]. Throws on any that do not read, are not over or overlap.
export function weeksFrom(argv, now = Date.now()) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--week', '--against'].includes(argv[i]) || argv[i + 1] == null || argv[i] in o) throw new Error(USAGE);
    o[argv[i]] = argv[i + 1];
  }
  const after = weekTo(o['--week'] ?? addDays(new Date(now).toISOString().slice(0, 10), -1)); // cut-ok: an ISO date
  const before = after && weekTo(o['--against'] ?? addDays(after.days[0], -1));
  if (!before) throw new Error(USAGE);
  if (after.to > now) throw new Error(`the week to ${after.days.at(-1)} is not over yet (UTC)`);
  if (before.to > after.from) throw new Error(`the week to ${before.days.at(-1)} is not before the week to ${after.days.at(-1)}`);
  return [before, after];
}

function main(argv) {
  let weeks;
  try { weeks = weeksFrom(argv); } catch (e) { console.error(e.message); return 2; }
  const repos = reposReviewed();
  const runs = reviewRuns(readLines(readUsageLog()));
  const sizeOf = (r) => {
    const { root, rounds } = repos.get(r.repo) ?? {};
    const inputs = rounds?.get(r.review)?.fingerprint?.inputs;
    return changedLines(root, inputs?.base_sha, inputs?.head);
  };
  const held = new Set(runs.map((r) => `${r.repo}\0${r.review}`));
  const inWeeks = (l) => weeks.some((w) => Date.parse(l.at) >= w.from && Date.parse(l.at) < w.to);
  const unlisted = [...repos].flatMap(([repo, { rounds }]) => [...rounds.values()].filter((l) => inWeeks(l) && !held.has(`${repo}\0${l.review_run}`))).length;
  console.log(reportText({ c: compareWeeks({ runs, weeks, sizeOf }), weeks, unlisted }));
  return 0;
}

if (isMain(import.meta.url, process.argv[1])) process.exitCode = main(process.argv.slice(2));
