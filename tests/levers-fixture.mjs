// A Levers view six weeks in, built by levers-view.mjs from fixture files on a scratch machine, and its
// slices written as levers-refresh.mjs writes them: three levers kept, two testing, codex waiting on a
// decision, a change log with a PR, a Claude Code update and settings changes, and merge time and parking
// in the view. desk-ui's Levers reads (tests/test_desk_ui_levers.mjs) and the app's Levers screen
// (desk/ui/src/levers.test.jsx) both draw from it. Set HOME to a scratch folder before importing.
//
//   import { NOW, sixWeeks, writeBuild } from './levers-fixture.mjs'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

const V = await import('../desk/bin/levers-view.mjs');
const { writeSlices } = await import('../desk/bin/levers-slices.mjs');

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const w = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const iso = (ms) => new Date(ms).toISOString();

const DS = 'bigbenjoman__desk-skills';
const REPOS = [
  { slug: DS, gh: 'bigbenjoman/desk-skills' },
  { slug: 'acme__ai-agents', gh: 'acme/ai-agents' },
  { slug: 'acme__studia-web', gh: 'acme/studia-web' },
];
const config = (gh, levers = 'auto') => `# desk config\n\n## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`${gh}\` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | \`none\` | \`${levers}\` |\n`;
const BASELINE = `PHASE 0 BASELINE: bigbenjoman__desk-skills, the 7 day(s) from 2026-11-06T15:23:07.463Z to 2026-11-13T15:23:07.463Z. Read-only: nothing is fetched, reset, checked out or written.

total (red CI counts every failed run in the repo, not only batch branches):
  tickets with work or a merge in the window: 36, accepted (PR merged): 24
  per accepted ticket: 38,881,286 input tokens · 174,824 output tokens · $17.52 API-equivalent, over 24 of 24
  fix tries per accepted ticket: 0.13 (3 made by accepted tickets)
  permission denials by command: 374 in all: cd 36 · grep 31
  levers on: none (114 start(s)) · not recorded (24 start(s))
`;

export const NOW = Date.parse('2026-12-29T08:07:00.000Z');
const START = Date.parse('2026-11-06T10:00:00.000Z');
const rows = Array.from({ length: 53 }, (_, i) => ({
  slug: DS, batch: null, key: `DS-${i + 1}`, admitted_at: iso(START + i * DAY), merged_at: iso(START + i * DAY + HOUR),
  cost: 17.4 - i * 0.015, cost_complete: true, input: 38_000_000 - i * 80_000, output: 150_000, starts: 4, denials: Math.max(1, 12 - Math.floor(i / 5)), fix_tries: i % 7 === 0 ? 1 : 0,
}));
const ev = (lever, o) => ({
  v: 1, eval_id: `evl_${lever}`, at: iso(NOW - 2 * HOUR), repo: DS, lever, state: o.state, arm_share_7d: 0.5,
  n: { on: o.on, off: o.off }, min_n: o.min ?? 30, max_n: 150,
  mechanism: { metric: 'm', unit: 'ratio', min_benefit: -0.25, est: -0.42, lo90: -0.55, hi90: -0.33, scope: 'repo' },
  cost: { ratio: 0.96, lo90: 0.9, hi90: 1.01, margin: 1.05, usd_per_admitted: { on: 16.8, off: 17.5 } },
  guardrails: [{ name: 'fix_tries_ratio', est: 1.02, lo90: 0.8, hi90: 1.2, margin: 1.25, p_worse: 0.1 }],
  decision: 'hold', reason_code: 'adopt_all_conditions',
});
const evals = [
  ev('preflight', { state: 'adopted', on: 40, off: 38 }), ev('wrappers', { state: 'adopted', on: 41, off: 40 }), ev('memory', { state: 'adopted', on: 36, off: 35 }),
  ev('failure-class', { state: 'trial', on: 19, off: 22 }), ev('review-reuse', { state: 'trial', on: 11, off: 12, min: 40 }),
];
const log = [
  { v: 1, id: 'l1', at: '2026-11-17T08:00:00.000Z', repo: DS, lever: 'preflight', kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'row_change' },
  { v: 1, id: 'l2', at: '2026-12-09T08:02:00.000Z', repo: DS, lever: 'preflight', kind: 'transition', from: 'trial', to: 'adopted', actor: 'controller', reason_code: 'adopt_all_conditions', eval_id: 'evl_preflight' },
  { v: 1, id: 'l3', at: '2026-12-26T08:04:00.000Z', repo: DS, lever: 'wrappers', kind: 'transition', from: 'trial', to: 'adopted', actor: 'controller', reason_code: 'adopt_all_conditions', eval_id: 'evl_wrappers' },
  { v: 1, id: 'l4', at: '2026-12-20T09:00:00.000Z', repo: DS, lever: 'codex', kind: 'needs_you', actor: 'controller', reason_code: 'own_step_error', reason: 'codex turned off twice' },
];
const side = (o) => ({ accepted: 0, costed: 0, median_usd: null, audited: 0, p0: null, p1: null, p2: null, ...o });
const LOGS = {
  'desk-skills': [
    { kind: 'pr', at: '2026-12-27T10:21:00.000Z', pr: 1509, ticket: 'DS-1021', title: 'A worker stops at start-up when its hooks or sign-in didn’t load', sha: 'abc1234def', paths: ['skills/x.md'],
      before: side({ accepted: 9, costed: 9, median_usd: 15.2 }), after: side({ accepted: 2, costed: 2, median_usd: 9 }) },
    { kind: 'config', at: '2026-12-28T15:20:00.000Z', row: '§3b Phase 0 levers', from: ['preflight'], to: ['auto', 'preflight'], file: '/c/config.md', before: side({}), after: side({}) },
  ],
  'ai-agents': [
    { kind: 'claude', at: '2026-12-26T21:57:00.000Z', from: '2.1.330', to: '2.1.331', ticket: 'AA-1', session: 's', before: side({ accepted: 14, costed: 14, median_usd: 15.2 }), after: side({ accepted: 11, costed: 11, median_usd: 9.8 }) },
  ],
};
const changeLogs = (r) => ({ log: { window_days: 7, entries: LOGS[r.name] ?? [] }, error: null });
// What each repo shipped: desk-skills' rows above with a red base's repair and a merge desk can't place, nine
// tickets in ai-agents, one with its cost not read whole, and none in studia-web. desk-skills' admissions are
// those tickets, one in five still open and one in nine failed, and the repair.
const follow = (x, o) => ({ key: x.key, at: x.admitted_at, end: 'merged', repair: false, cost: x.cost, cost_complete: true, ...o });
const followed = [...rows.map((x) => follow(x)), ...rows.filter((_, i) => i % 5 === 0).map((x, i) => follow(x, { key: `DS-7${i}`, end: 'open', cost: 21.4, cost_complete: i % 2 > 0 })),
  ...rows.filter((_, i) => i % 9 === 0).map((x, i) => follow(x, { key: `DS-8${i}`, end: 'failed', cost: 9.75 })), follow(rows[50], { key: 'DS-900', cost: 3.25, repair: true })];
const withAdmitted = (s) => ({ ...s, admitted: s.rows.filter((x) => !x.base_red_repair).map((x) => ({ key: x.key, at: x.admitted_at })) });
const shipped = (r) => withAdmitted({
  [DS]: { rows: [...rows, { ...rows[50], key: 'DS-900', cost: 3.25, base_red_repair: true }], admissions: 55, followed, errors: [],
    gaps: [{ key: 'DS-12', pr: 340, merged_at: null, why: 'the queue kept its PR but no merge date' }] },
  'acme__ai-agents': { rows: rows.slice(40, 49).map((x, i) => ({ ...x, slug: 'acme__ai-agents', key: `AA-${i + 1}`, cost: 24 + i, ...(i === 3 ? { cost_complete: false } : {}) })), admissions: 9, errors: [], gaps: [] },
}[r.slug] ?? { rows: [], admissions: 0, errors: [], gaps: [] });

// The view, on a fresh scratch machine each call. `levers` is every repo's levers row: `none` is board 2's
// empty state (F), no repo enrolled and nothing merged yet.
export function sixWeeks({ levers = 'auto' } = {}) {
  const base = scratch('levers-fixture-');
  const configRoot = join(base, 'config');
  const root = join(base, 'autopilot');
  for (const r of REPOS) {
    w(join(configRoot, 'repos', r.slug, 'config.md'), config(r.gh, levers));
    const sup = join(root, r.slug, 'supervisor.json');
    w(sup, '{}\n');
    utimesSync(sup, new Date(NOW - MIN), new Date(NOW - MIN));
  }
  w(join(root, DS, 'phase0-baseline-2026-11-13.txt'), BASELINE);
  w(join(root, DS, 'lever-evals.jsonl'), jsonl(evals));
  w(join(root, DS, 'levers.jsonl'), jsonl(log));
  w(join(root, DS, 'levers-evidence/evl_1.jsonl'), jsonl(rows));
  const view = V.buildView({ root, configRoot, now: NOW, tz: 'UTC', generatedAt: NOW, changeLogs, shippedInputs: levers === 'none' ? () => shipped({}) : shipped });
  view.panels.merge_stages = { repos: [
    { name: 'ai-agents', prs: 1, stages: { desk: { n: 1, median: 40, p75: 40 }, merge: { n: 1, median: 30, p75: 30 } } },
    { name: 'desk-skills', prs: 66, stages: { desk: { n: 66, median: 138, p75: 330 }, undraft: { n: 60, median: 8, p75: 11 }, merge: { n: 66, median: 5, p75: 19 } }, outage: 0 }] };
  view.panels.stuck_time = { repos: [{ name: 'desk-skills', weeks: [{ week: '2026-W53', hours: 20, tickets: 5, causes: [],
    groups: { stalled: { hours: 4, tickets: 2, causes: [{ cause: 'usage', hours: 4, tickets: 2, link: null }] }, held: { hours: 16, tickets: 3, causes: [{ cause: 'merge-held', hours: 16, tickets: 3, link: null }] } } }] }] };
  return view;
}

// Board 2's missing number (D): the same six weeks, with no ticket's cost recorded to date, as
// levers-view.mjs words it when tickets merged but none has the figure.
export function missingCost() {
  const view = sixWeeks();
  const cost = view.panels.trends.metrics.cost;
  cost.callouts = { ...cost.callouts, to_date: null };
  cost.reasons = { ...cost.reasons, to_date: 'tickets merged, none with this figure recorded' };
  return view;
}

// Writes `view` as a Levers build does into `dir`: view.json, its slices and its Changes slices.
export function writeBuild(dir, view) {
  w(join(dir, 'view.json'), `${JSON.stringify(view)}\n`);
  writeSlices(dir, view);
  V.writeChangesSlices(view, dir, NOW);
}

// `node tests/levers-fixture.mjs <out>`: for a test that cannot load desk's Node modules itself (the
// app's, under jsdom), writes the build to <out>/levers, the static pages to <out>/pages/<file>, and
// desk-ui's answer to each GET /api/levers/<page> to <out>/api/<page>.json as { status, json }: 3 minutes
// after the build, as <page>@stale.json 3 hours after it, and as <page>@old.json 30 hours after it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2]) {
  const out = process.argv[2];
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const { makeLevers } = await import('../desk/bin/desk-ui-levers.mjs');
  const view = sixWeeks();
  const dir = join(out, 'levers');
  writeBuild(dir, view);
  for (const [file, html] of Object.entries(renderPages(view))) w(join(out, 'pages', file), html);
  const names = ['overview', 'levers', 'trends', 'trends-ai-agents', 'changes', 'ops', ...view.panels.board.levers.map((l) => `lever-${l.lever}`)];
  for (const [suffix, after] of [['', 3 * MIN], ['@stale', 3 * HOUR], ['@old', 30 * HOUR]]) {
    const L = makeLevers({ dir: () => dir, now: () => NOW + after });
    for (const n of names) w(join(out, 'api', `${n}${suffix}.json`), JSON.stringify(n === 'ops' ? L.ops() : L.page(n)));
  }
  // Board 2's missing number (D) and empty (F) states: their own builds, written as
  // levers@<state>/, pages/index@<state>.html and api/overview@<state>.json.
  for (const [state, v] of [['missing', missingCost()], ['empty', sixWeeks({ levers: 'none' })]]) {
    const d = join(out, `levers@${state}`);
    writeBuild(d, v);
    w(join(out, 'pages', `index@${state}.html`), renderPages(v)['index.html']);
    w(join(out, 'api', `overview@${state}.json`), JSON.stringify(makeLevers({ dir: () => d, now: () => NOW + 3 * MIN }).page('overview')));
  }
}
