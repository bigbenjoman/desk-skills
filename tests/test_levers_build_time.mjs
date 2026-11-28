// suite: levers build time (the Levers view and page built from inputs as large as the machine's)
// layer: L2
// budget: 60 DS-1067
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
process.env.HOME = scratch('levers-build-home-');
const V = await import('../desk/bin/levers-view.mjs');
const P = await import('../desk/bin/levers-page.mjs');

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const w = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const iso = (ms) => new Date(ms).toISOString();
const NOW = Date.parse('2026-11-28T07:00:00.000Z');

// Four repos on auto, sized from the inputs on the machine on 28 Nov: desk-skills with 60 evaluations,
// each with its evidence file of about 400 tickets, and 220 lever log events; the other three smaller.
const REPOS = [
  { slug: 'bigbenjoman__desk-skills', gh: 'bigbenjoman/desk-skills', evals: 60, rows: 400, events: 220, changes: 1000 },
  { slug: 'acme__ai-agents', gh: 'acme/ai-agents', evals: 15, rows: 150, events: 60, changes: 100 },
  { slug: 'acme__studia-web', gh: 'acme/studia-web', evals: 15, rows: 150, events: 60, changes: 90 },
  { slug: 'acme__tools', gh: 'acme/tools', evals: 10, rows: 100, events: 40, changes: 60 },
];
const LEVERS = ['preflight', 'wrappers', 'memory', 'failure-class', 'review-reuse', 'codex'];
const config = (gh) => `# desk config

## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`${gh}\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`auto\` |
`;
const ev = (slug, lever, at, i) => ({
  v: 1, eval_id: `evl_${lever}_${i}`, at: iso(at), repo: slug, lever, state: i % 3 ? 'trial' : 'adopted', arm_share_7d: 0.5,
  n: { on: 40, off: 38 }, min_n: 30, max_n: 150,
  mechanism: { metric: 'm', unit: 'ratio', min_benefit: -0.25, est: -0.42, lo90: -0.55, hi90: -0.33, scope: 'repo' },
  cost: { ratio: 0.96, lo90: 0.9, hi90: 1.01, margin: 1.05, usd_per_admitted: { on: 16.8, off: 17.5 } },
  guardrails: [{ name: 'fix_tries_ratio', est: 1.02, lo90: 0.8, hi90: 1.2, margin: 1.25, p_worse: 0.1 }],
  decision: 'hold', reason_code: 'adopt_all_conditions',
});
const ticket = (slug, i, n) => {
  const admitted = NOW - 40 * DAY + Math.floor((i * 40 * DAY) / n);
  return {
    slug, batch: null, key: `T-${i + 1}`, admitted_at: iso(admitted), merged_at: iso(admitted + 6 * HOUR), cost: 12 + (i % 9), cost_complete: true,
    input: 30_000_000 + i * 1000, output: 150_000, starts: 3, denials: i % 5, fix_tries: i % 7 === 0 ? 1 : 0, on: i % 2 === 0, arm: i % 2 ? 'off' : 'on',
  };
};

const base = scratch('levers-build-');
const configRoot = join(base, 'config');
const root = join(base, 'autopilot');
const logs = {};
for (const r of REPOS) {
  w(join(configRoot, 'repos', r.slug, 'config.md'), config(r.gh));
  const state = join(root, r.slug);
  const sup = join(state, 'supervisor.json');
  w(sup, '{}\n');
  utimesSync(sup, new Date(NOW - MIN), new Date(NOW - MIN));
  const tickets = Array.from({ length: r.rows }, (_, i) => ticket(r.slug, i, r.rows));
  const evals = Array.from({ length: r.evals }, (_, i) => ev(r.slug, LEVERS[i % LEVERS.length], NOW - (r.evals - i) * 6 * HOUR, i));
  for (const e of evals) w(join(state, 'levers-evidence', `${e.eval_id}.jsonl`), jsonl(tickets));
  w(join(state, 'lever-evals.jsonl'), jsonl(evals));
  w(join(state, 'levers.jsonl'), jsonl(Array.from({ length: r.events }, (_, i) => ({
    v: 1, id: `l${i}`, at: iso(NOW - 30 * DAY + i * Math.floor((30 * DAY) / r.events)), repo: r.slug, lever: LEVERS[i % LEVERS.length],
    kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'row_change',
  }))));
  // The change log, 1,250 entries over the 30 days across the four repos.
  const side = (k) => ({ accepted: 8 + (k % 5), costed: 8, median_usd: 14.2 + (k % 3), audited: 4, p0: 0, p1: 0.25, p2: 1 });
  logs[r.slug] = Array.from({ length: r.changes }, (_, i) => {
    const kind = i % 10 === 0 ? 'config' : i % 25 === 1 ? 'claude' : 'pr';
    const at = iso(NOW - 30 * DAY + Math.floor((i * 30 * DAY) / r.changes));
    if (kind === 'config') return { kind, at, row: '§3b Phase 0 levers', from: ['none'], to: ['auto'], before: side(i), after: side(i + 1) };
    if (kind === 'claude') return { kind, at, from: '2.1.40', to: '2.1.41', ticket: `T-${i}`, before: side(i), after: side(i + 1) };
    return { kind, at, pr: 1000 + i, ticket: `T-${i}`, title: `fix(levers): change number ${i} to how a worker behaves`, sha: `${i}`.padStart(40, 'a'), paths: ['skills/desk-ticket/SKILL.md'], before: side(i), after: side(i + 1) };
  });
}
const changeLogs = (r) => ({ log: { window_days: 7, entries: logs[r.slug] ?? [] }, error: null });

// AC1: the view and the page, built as the supervisor's refresh builds them, in under 30 seconds.
{
  const t0 = Date.now();
  const view = V.buildView({ root, configRoot, now: NOW, tz: 'Europe/London', generatedAt: NOW, changeLogs });
  const t1 = Date.now();
  const html = P.renderPage(view);
  const t2 = Date.now();
  console.log(`     view ${t1 - t0} ms, page ${t2 - t1} ms, ${(html.length / 1e6).toFixed(1)} MB`);
  t('DS-1067 AC1 the fixture has 1,250 changes in 4 repos', `${view.panels.change_log.entries.length} ${view.repos.length}`, '1250 4');
  t('DS-1067 AC1 the view and the page build in under 30 s', t2 - t0 < 30_000, true);
}

// A merged ticket's spend is read from its worker logs once: a later build with the same queue entry
// and logs takes it from the cache beside the page, and a log that changed is read again.
{
  const state = join(base, 'batch');
  const queue = join(state, 'queue.json');
  const result = (usd) => JSON.stringify({ type: 'result', total_cost_usd: usd, duration_ms: 1000, modelUsage: { m: { inputTokens: 10, outputTokens: 1 } } });
  const log = join(state, 'logs', 'T-1.log');
  w(log, `${result(3)}\n`);
  w(queue, JSON.stringify({ tickets: { 'T-1': { key: 'T-1', added_at: iso(NOW - 2 * DAY - HOUR), merged_at: iso(NOW - 2 * DAY) }, 'T-2': { key: 'T-2', added_at: iso(NOW - DAY) } } }));
  // The log's time after its ticket was admitted, as a worker writes it.
  utimesSync(log, new Date(NOW - 2 * DAY - MIN), new Date(NOW - 2 * DAY - MIN));
  const memoFile = join(base, 'memo', 'change-spend.json');
  const batches = [{ name: null, queue, state }];
  const build = () => { const memo = V.spendMemo(memoFile); const got = V.mergedSpend('o__r', batches, NOW, memo); memo.save(); return got; };
  t('DS-1067 a merged ticket\'s spend is read from its logs, and an unmerged one is left out', JSON.stringify(build()), JSON.stringify([{ key: 'T-1', merged_at: iso(NOW - 2 * DAY), cost: 3, cost_complete: true }]));
  // Other contents of the same size and time: only a read of the log would see them.
  w(log, `${result(4)}\n`);
  utimesSync(log, new Date(NOW - 2 * DAY - MIN), new Date(NOW - 2 * DAY - MIN));
  t('DS-1067 a second build takes it from the cache, reading no log', build()[0]?.cost, 3);
  w(log, `${result(5.5)}\n`);
  utimesSync(log, new Date(NOW - 2 * DAY), new Date(NOW - 2 * DAY));
  t('DS-1067 a log that changed is read again', build()[0]?.cost, 5.5);
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
