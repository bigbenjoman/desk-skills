// suite: levers build time (the Levers view and page built from inputs as large as the machine's)
// layer: L1
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
process.env.HOME = scratch('levers-build-home-');
const V = await import('../desk/bin/levers-view.mjs');
const P = await import('../desk/bin/levers-page.mjs');
const C = await import('../desk/bin/desk-changes.mjs');
const { writeSlices } = await import('../desk/bin/levers-slices.mjs');
const { shippedRows } = await import('../desk/bin/shipments.mjs');
const { recordEnded } = await import('../desk/bin/cloud-worker.mjs');
const { writeJsonAtomic, writeTextAtomic } = await import('../desk/bin/dir-lock.mjs');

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
  // The change log, 1,250 entries over the 30 days across the four repos; their before and after
  // figures are worked out from the spend inside the timed build, as changeLog does.
  logs[r.slug] = Array.from({ length: r.changes }, (_, i) => {
    const kind = i % 10 === 0 ? 'config' : i % 25 === 1 ? 'claude' : 'pr';
    const at = iso(NOW - 30 * DAY + Math.floor((i * 30 * DAY) / r.changes));
    if (kind === 'config') return { kind, at, row: '§3b Phase 0 levers', from: ['none'], to: ['auto'] };
    if (kind === 'claude') return { kind, at, from: '2.1.40', to: '2.1.41', ticket: `T-${i}` };
    return { kind, at, pr: 1000 + i, ticket: `T-${i}`, title: `fix(levers): change number ${i} to how a worker behaves`, sha: `${i}`.padStart(40, 'a'), paths: ['skills/desk-ticket/SKILL.md'] };
  });
}
const WINDOW = 7 * DAY;
const withFigures = (entries, tickets) => entries.map((e) => {
  const at = Date.parse(e.at);
  return { ...e, before: C.sideOf({ tickets, audits: [], from: at - WINDOW, to: at }), after: C.sideOf({ tickets, audits: [], from: at, to: at + WINDOW }) };
});

// Each repo's merged tickets in one batch, as many as its changes, each with a worker log of about
// 12 KB: the spend the change log's figures read, parsed from every log on a build with no cache yet.
const usage = { input_tokens: 1200, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 800, output_tokens: 300 };
const workerLog = (i) => `${Array.from({ length: 40 }, (_, k) => JSON.stringify({ type: 'assistant', message: { id: `m${i}_${k}`, model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: 'x'.repeat(120) }] } })).join('\n')}\n${JSON.stringify({ type: 'result', total_cost_usd: 12 + (i % 9), duration_ms: 600_000, modelUsage: { 'claude-opus-5-5': { inputTokens: 48_000, outputTokens: 12_000 } } })}\n`;
const batchesOf = {};
for (const r of REPOS) {
  const state = join(base, 'batches', r.slug);
  const tickets = {};
  for (let i = 0; i < r.changes; i++) {
    const added = NOW - 30 * DAY + Math.floor((i * 30 * DAY) / r.changes);
    tickets[`T-${i}`] = { key: `T-${i}`, added_at: iso(added), merged_at: iso(added + 6 * HOUR) };
    const log = join(state, 'logs', `T-${i}.log`);
    w(log, workerLog(i));
    utimesSync(log, new Date(added + 5 * HOUR), new Date(added + 5 * HOUR));
  }
  w(join(state, 'queue.json'), JSON.stringify({ tickets }));
  batchesOf[r.slug] = [{ name: null, queue: join(state, 'queue.json'), state }];
}

// AC1: everything a refresh does in under 30 seconds: every merged ticket's spend, and its row for the
// trends, read from its worker logs on a build with no cache yet, the change log's figures from that spend, the view, the page, and
// writing view.json, its slices, the Changes slices and the page. The change log's git read is the
// fixture's (`changeLogs`), so the spend and figures are worked out here as readChangeLog does.
{
  const out = join(base, 'cold');
  const t0 = Date.now();
  const memo = V.spendMemo(join(out, 'change-spend.json'));
  const spent = Object.fromEntries(REPOS.map((r) => [r.slug, V.mergedSpend(r.slug, batchesOf[r.slug], NOW, memo)]));
  memo.save();
  const figured = Object.fromEntries(REPOS.map((r) => [r.slug, withFigures(logs[r.slug], spent[r.slug])]));
  const t1 = Date.now();
  const changeLogs = (r) => ({ log: { window_days: 7, entries: figured[r.slug] ?? [] }, error: null });
  const rowMemo = V.spendMemo(join(out, 'measured-rows.json'));
  const view = V.buildView({ root, configRoot, now: NOW, tz: 'Europe/London', generatedAt: NOW, changeLogs, shippedInputs: (r) => shippedRows(r.slug, batchesOf[r.slug], NOW, rowMemo) });
  rowMemo.save();
  const t2 = Date.now();
  const pages = P.renderPages(view);
  writeJsonAtomic(join(out, 'view.json'), view);
  writeSlices(out, view);
  V.writeChangesSlices(view, out, NOW);
  V.writePages(out, pages);
  const t3 = Date.now();
  const sizes = Object.values(pages).map((h) => Buffer.byteLength(h));
  console.log(`     spend and figures ${t1 - t0} ms, view ${t2 - t1} ms, pages and writes ${t3 - t2} ms, ${sizes.length} pages, the largest ${(Math.max(...sizes) / 1024).toFixed(0)} KB`);
  t('DS-1069 AC1 at this size every page is under 300 KB', Object.entries(pages).filter(([, h]) => Buffer.byteLength(h) >= 300 * 1024).map(([f]) => f).join(), '');
  const costed = Object.values(spent).flat().filter((x) => x.cost > 0).length;
  t('DS-1067 AC1 the fixture has 1,250 merged tickets with their logs, and 1,250 changes in 4 repos', `${costed} ${view.panels.change_log.entries.length} ${view.repos.length}`, '1250 1250 4');
  t('DS-1067 AC1 each change\'s figures come from the spend read', figured['bigbenjoman__desk-skills'][500].before.costed > 0, true);
  t('DS-1067 AC1 the refresh wrote the view, the page and the Changes slices', ['view.json', 'index.html', join('view', 'changes-1.json')].every((f) => existsSync(join(out, f))), true);
  t('DS-1067 AC1 the spend, the figures, the view, the page and their writes take under 30 s', t3 - t0 < 30_000, true);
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

// DS-1493: the trends read every ticket merged in the window, however long ago it was admitted,
// and a cloud ticket's row is read again once its usage is collected, which changes none of its logs.
{
  const state = join(base, 'batch-1493');
  const queue = join(state, 'queue.json');
  w(queue, JSON.stringify({ tickets: {
    'M-1': { key: 'M-1', added_at: iso(NOW - 200 * DAY), merged_at: iso(NOW - 10 * DAY) },
    'M-2': { key: 'M-2', added_at: iso(NOW - 300 * DAY), merged_at: iso(NOW - 190 * DAY) },
    'M-3': { key: 'M-3', added_at: iso(NOW - 3 * DAY), merged_at: iso(NOW - 2 * DAY), location: 'cloud', cloud: { session: 'sess-1', url: 'https://claude.ai/code/sess-1' } },
  } }));
  const memoFile = join(base, 'memo', 'measured-rows.json');
  const read = () => { const memo = V.spendMemo(memoFile); const { rows } = shippedRows('o__r', [{ name: null, queue, state }], NOW, memo); memo.save(); return rows; };
  const rows = read();
  t('DS-1493 shipped: by merge time, admitted before the window or not', rows.map((r) => r.key).sort().join(), 'M-1,M-3');
  const cloudInput = (rs) => rs.find((r) => r.key === 'M-3').tokens.input;
  recordEnded(state, [{ session: 'sess-1', key: 'M-3', at: iso(NOW - DAY), usage: { input: 5, output: 1, cache_read: 0, cache_write: 0 } }], NOW);
  t('DS-1493 shipped: a cloud ticket is read again once its usage is collected', `${cloudInput(rows)} ${cloudInput(read())}`, 'null 5');
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
