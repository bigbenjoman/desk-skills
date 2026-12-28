// suite: levers view (one view model of every repo's levers, with input ages and the honesty rules)
// layer: L2
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';
import { shippedFrom } from './shipped-fixture.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const j = (v) => JSON.stringify(v);
// The card of page `html` labelled `id`, and its table's rows as [heading, ...cells], their text alone.
const cardOf = (html, id) => new RegExp(`aria-labelledby="${id}"[^]*?</section>`).exec(html)[0];
const cells = (html, id) => [...cardOf(html, id).matchAll(/<tr><th scope="row">(.*?)<\/th>(.*?)<\/tr>/g)]
  .map((m) => [m[1], ...[...m[2].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => c[1])].map((x) => x.replace(/<br>/g, ' ').replace(/<[^>]+>/g, '')));
process.env.HOME = scratch('levers-view-home-');
const V = await import('../desk/bin/levers-view.mjs');

const NOW = Date.parse('2026-11-15T09:00:00.000Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const w = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
const jsonl = (rows) => rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';

const REPOS = [
  { slug: 'bigbenjoman__desk-skills', gh: 'bigbenjoman/desk-skills', levers: '`preflight`' },
  { slug: 'acme__ai-agents', gh: 'acme/ai-agents', levers: '`none`' },
  { slug: 'acme__studia-web', gh: 'acme/studia-web', levers: null },
  { slug: 'acme__studia-zendesk', gh: 'acme/studia-zendesk', levers: null },
];
const config = (gh, levers) => `# desk config

## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`${gh}\` |
| Default branch | \`main\` |
${levers == null ? '' : `
## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | ${levers} |
`}`;

// The real baseline's total block, its long denials list cut short.
const BASELINE = `PHASE 0 BASELINE: bigbenjoman__desk-skills, the 7 day(s) from 2026-11-06T15:23:07.463Z to 2026-11-13T15:23:07.463Z. Read-only: nothing is fetched, reset, checked out or written.

total (red CI counts every failed run in the repo, not only batch branches):
  tickets with work or a merge in the window: 36, accepted (PR merged): 24
  spent in the window: 1,269,094,655 input tokens · 5,451,417 output tokens · $536.83 API-equivalent (7 run(s) with no result event not counted)
  per accepted ticket: 38,881,286 input tokens · 174,824 output tokens · $17.52 API-equivalent, over 24 of 24
  fix tries per accepted ticket: 0.13 (3 made by accepted tickets)
  repair cycles by kind: checks 2 · review 2 · conflict 1
  needs-you items: 4 raised (worker parks) · 11 answered (from the digest)
  permission denials by command: 374 in all: cd 36 · grep 31 · with-lock.sh 26
  Stage 4b review rounds: 33
  levers on: none (114 start(s)) · not recorded (24 start(s))

Usage readings name no login.
`;

// A fixture machine: four configured repos, each supervisor ticked a minute ago, and `files` written
// under the autopilot root (paths relative to it).
function machine({ repos = REPOS, files = {}, supervisorAge = {} } = {}) {
  const base = scratch('levers-view-');
  const configRoot = join(base, 'config');
  const root = join(base, 'autopilot');
  for (const r of repos) {
    w(join(configRoot, 'repos', r.slug, 'config.md'), config(r.gh, r.levers));
    const sup = join(root, r.slug, 'supervisor.json');
    w(sup, '{"idle":null,"notified":[]}\n');
    const at = new Date(NOW - (supervisorAge[r.slug] ?? MIN));
    utimesSync(sup, at, at);
  }
  w(join(root, 'bigbenjoman__desk-skills', 'phase0-baseline-2026-11-13.txt'), BASELINE);
  for (const [p, body] of Object.entries(files)) w(join(root, p), body);
  return { root, configRoot, out: join(base, 'out'), shippedInputs: shippedFrom(files) };
}
const view = (m, extra = {}) => V.buildView({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', shippedInputs: m.shippedInputs, ...extra });

const DS = 'bigbenjoman__desk-skills';
const evalRow = (lever, o = {}) => ({
  v: 1, eval_id: `evl_${lever}`, at: o.at ?? iso(2 * HOUR), repo: DS, lever, layer: 'low', state: o.state ?? 'trial', arm_share_7d: 0.5,
  n: { on: o.on ?? 18, off: o.off ?? 19, pooled_on: 71, pooled_off: 68, excluded: { pin_mismatch: 0, cost_incomplete: 0, fp_reset: 0 } },
  min_n: 30, max_n: 150,
  mechanism: o.mechanism ?? { metric: 'denials_per_start', unit: 'ratio', min_benefit: -0.25, est: -0.58, lo90: -0.71, hi90: -0.41, p_benefit: 0.97, scope: 'pooled' },
  cost: o.cost ?? { ratio: 0.98, lo90: 0.88, hi90: 1.09, margin: 1.05, usd_per_admitted: { on: 17.1, off: 17.45 }, scope: 'pooled' },
  guardrails: o.guardrails ?? [], decision: 'hold', reason_code: 'below_min_sample', next: { earliest_change: '2026-11-27', needs: '12 more tickets in the smaller arm' },
});
const cell = (v, lever, repo = 'desk-skills') => v.panels.board.levers.find((l) => l.lever === lever).cells.find((c) => c.repo === repo);
const autoRepos = REPOS.map((r) => (r.slug === DS ? { ...r, levers: '`auto`' } : r));

// DS-1441 AC5: in an auto repo where preflight has no evaluation on record, its haiku value is not
// drawn, and the lever says why; once a row weighs it, nothing is held.
{
  const none = cell(view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers')]) } })), 'preflight');
  t('DS-1441 AC5 with no evaluation on record, the preflight cell holds haiku back and says why', JSON.stringify(none.held), JSON.stringify({ values: ['haiku'], why: 'haiku is not drawn until preflight has an evaluation on record in desk-skills' }));
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const html = Object.values(renderPages(view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers')]) } })))).join('\n');
  t('DS-1441 AC5 and the Levers page shows it on the lever', html.includes('Haiku is not drawn until preflight has an evaluation on record in desk-skills.'), true);
  const weighed = cell(view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('preflight')]) } })), 'preflight');
  t('DS-1441 with one, nothing is held', weighed.held ?? null, null);
  const notEnrolled = cell(view(machine({ repos: REPOS, files: {} })), 'preflight');
  t('DS-1441 a repo not set to auto draws nothing, so nothing is said held', notEnrolled.held ?? null, null);
}

// DS-1562: a quality-risk lever the row's trial: does not name reads eligible, not drawing, weighed or
// not, and is not counted as being tested; one it names is.
{
  const repos = REPOS.map((r) => (r.slug === DS ? { ...r, levers: '`progress-budget` `auto` `trial:finder-model=sonnet`' } : r));
  const v = view(machine({ repos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('codex', { on: null, off: null }), evalRow('finder-model')]) } }));
  t('DS-1562 an evaluated lever reads eligible, not drawing', j([cell(v, 'codex').state, cell(v, 'codex').status]), j(['eligible', 'eligible, not drawing']));
  t('DS-1562 so does one never evaluated', cell(v, 'review-reuse').status, 'eligible, not drawing');
  t('DS-1562 one the row names stays on trial', cell(v, 'finder-model').state, 'trial');
  t('DS-1562 only that one counts as being tested', v.line.testing, 1);
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const pages = renderPages(v);
  t('DS-1562 AC2 the Levers page badges it', /data-lever="codex".*?>Eligible, not drawing<\/span>/.test(pages['levers.html']), true);
  t('DS-1562 AC2 and its own page says why', pages['lever-codex.html'].includes('Eligible, not drawing in desk-skills: its levers row does not name trial:codex.'), true);

  // Counts from an earlier trial carry the words too, and so does a repo beside one in another state.
  const WEB = 'acme__studia-web';
  const two = REPOS.map((r) => ([DS, WEB].includes(r.slug) ? { ...r, levers: r.slug === WEB ? '`auto`' : '`auto` `trial:codex`' } : r));
  const web = (dsState) => renderPages(view(machine({ repos: two, files: {
    [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('codex', { state: dsState })]),
    ...(dsState === 'reverted' ? { [`${DS}/levers.jsonl`]: jsonl([{ v: 1, id: 'r1', at: iso(3 * HOUR), repo: DS, lever: 'codex', kind: 'transition', from: 'trial', to: 'reverted', actor: 'levers-evaluate', reason_code: 'x', reason: 'x' }]) } : {}),
    [`${WEB}/lever-evals.jsonl`]: jsonl([{ ...evalRow('codex', { on: 18, off: 19 }), repo: WEB }]),
  } })));
  const tr = (p) => p['levers.html'].match(/<tr[^>]*data-lever="codex".*?<\/tr>/s)[0];
  const tested = web('trial');
  t('DS-1562 AC2 a lever tested in one repo says where it is not drawing', [/Being tested/.test(tr(tested)), tr(tested).includes('Eligible, not drawing in studia-web</span>'), tested['lever-codex.html'].includes('Eligible, not drawing in studia-web: its levers row does not name trial:codex.'), tested['lever-codex.html'].includes('studia-web <span class="note">eligible, not drawing</span>')].join(), 'true,true,true,true');
  const off = web('reverted');
  t('DS-1562 AC2 so does one turned off in another', [/Off · /.test(tr(off)), tr(off).includes('Eligible, not drawing in studia-web</span>')].join(), 'true,true');
  const counts = renderPages(view(machine({ repos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('codex')]) } })));
  t('DS-1562 AC2 the counts of an eligible lever do not say it went off', [tr(counts).includes('18 on · 19 off'), tr(counts).includes('<span class="note">eligible, not drawing</span>'), tr(counts).includes('until it went off')].join(), 'true,true,false');
}

// AC1: below the minimum sample, no verdict, the label says how far, and the interval is there.
{
  const v = view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers')]) } }));
  const e = cell(v, 'wrappers').effect;
  t('AC1 verdict is null below the minimum', e.verdict, null);
  t('AC1 label', e.label, 'too early: 18 of 30');
  t('AC1 the interval is present', `${e.lo90} to ${e.hi90}`, '-0.71 to -0.41');
  t('AC1 n is carried with it', e.n, 18);
  t('AC1 the point estimate shows from 10 per arm', e.est, -0.58);
  t('AC1 the cost ratio below the minimum has no words either', cell(v, 'wrappers').cost.verdict, null);
  t('AC1 a point estimate below 10 per arm is hidden', V.effectView({ est: -0.5, lo90: -0.9, hi90: 0.1 }, 6, 30).est, null);
}

// AC2 and AC3: a guardrail may read breached before the minimum sample, but never ok.
{
  const g = [
    { name: 'fix_tries_ratio', scope: 'repo', est: 1.9, lo90: 1.3, hi90: 2.6, margin: 1.25, p_worse: 0.9, status: 'too_early' },
    { name: 'acceptance_rate', scope: 'repo', est: -0.01, lo90: -0.09, hi90: 0.07, margin: -0.05, p_worse: 0.2, status: 'ok' },
  ];
  const v = view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers', { on: 12, off: 12, guardrails: g })]) } }));
  const [worse, within] = cell(v, 'wrappers').guardrails;
  t('AC2 worse beyond its margin with 90% probability at 12 per arm is breached', worse.status, 'breached');
  t('AC3 within its margin at 12 per arm is too early, whatever the row said', within.status, 'too_early');
  t('AC2 the guardrails panel carries the same statuses', j(v.panels.guardrails.rows.map((r) => r.status)), '["breached","too_early"]');
  t('AC3 at the minimum, within the margin reads ok', V.guardrailStatus({ p_worse: 0.2, est: 0 }, 30, 30), 'ok');
}

// AC4: a cost interval of 0.91 to 1.03 is not worse than off, and states no saving.
{
  const c = V.costView({ ratio: 0.97, lo90: 0.91, hi90: 1.03, margin: 1.05, usd_per_admitted: { on: 16.9, off: 17.4 } }, 31, 30, true);
  t('AC4 words', c.label, 'not worse than off');
  t('AC4 no saving is stated, even adopted', c.saving_usd, null);
  const s = V.costView({ ratio: 0.9, lo90: 0.85, hi90: 0.96, margin: 1.05, usd_per_admitted: { on: 15.7, off: 17.4 } }, 31, 30, true);
  t('AC4 a saving shows only for an adopted lever wholly under 1.00', j(s.saving_usd), '{"lo":0.7,"hi":2.61}');
  t('AC4 a trial lever shows no saving', V.costView({ lo90: 0.85, hi90: 0.96, usd_per_admitted: { off: 17.4 } }, 31, 30, false).saving_usd, null);
  t('AC4 an interval over the margin can\'t rule out worse', V.costView({ lo90: 0.95, hi90: 1.12 }, 31, 30).label, "can't rule out worse");
}

// AC5: one repo's supervisor 25 minutes old marks only its column stale.
{
  const v = view(machine({ supervisorAge: { 'acme__ai-agents': 25 * MIN } }));
  const col = Object.fromEntries(v.repos.map((r) => [r.name, r.column]));
  t('AC5 ai-agents is stale', col['ai-agents'], 'stale');
  t('AC5 the others are not', j([col['desk-skills'], col['studia-web'], col['studia-zendesk']]), '["ok","ok","ok"]');
  t('AC5 its age is in words', v.repos.find((r) => r.name === 'ai-agents').supervisor.words, '25 minutes ago');
}

// AC6: the newest evaluation row 30 hours old makes the lever board stale, with the age in words.
{
  const v = view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers', { at: iso(40 * HOUR) }), evalRow('memory', { at: iso(30 * HOUR) })]) } }));
  t('AC6 the board is stale', v.panels.board.state, 'stale');
  t('AC6 with its age in words', v.panels.board.age.words, '30 hours ago');
}

// DS-1000 AC4: an auto repo whose §3b Worker models already runs its finders on the finder-model
// lever's alias never draws it, and the view says why in one line.
{
  const m = machine({ repos: autoRepos });
  w(join(m.configRoot, 'repos', DS, 'config.md'), `${config('bigbenjoman/desk-skills', '`auto`')}| Worker models | \`default\` | \`default finder=sonnet\` |\n`);
  const c = cell(view(m), 'finder-model');
  t('DS-1000 AC4 the cell reads ineligible', c.state, 'ineligible');
  t('DS-1036 one line says that model would be the baseline', c.note, 'not tested in desk-skills: §3b Worker models already runs its finders on one of sonnet, haiku, so that value would be the baseline');
  t('DS-1000 AC4 the other levers are unaffected', cell(view(m), 'codex').state, 'eligible');
  w(join(m.configRoot, 'repos', DS, 'config.md'), `${config('bigbenjoman/desk-skills', '`auto`')}| Worker models | \`default\` | \`default finder=opus\` |\n`);
  t('DS-1036 finder=opus, none of its models: finder-model reads eligible, as any quality-risk lever the row does not name', cell(view(m), 'finder-model').state, 'eligible');
}
// DS-1456 AC12: a repo at `cloud local=<n>%` reads the levers needing local workers eligible, noting
// they are for its local share only; at plain cloud they stay ineligible.
{
  const m = machine({ repos: autoRepos });
  w(join(m.configRoot, 'repos', DS, 'config.md'), `${config('bigbenjoman/desk-skills', '`auto`')}| Worker location | \`local\` | \`cloud local=25%\` |\n`);
  const c = cell(view(m), 'handoff-threshold');
  t('DS-1456 AC12 at a local share the cell is not ineligible', c.state, 'off');
  t('DS-1456 AC12 and notes the local share only', c.share_only, 'local share only');
  t('DS-1456 AC12 a lever needing nothing local carries no note', cell(view(m), 'codex').share_only, undefined);
  const table = (await import('../desk/bin/levers-slices.mjs')).leversSlice(view(m)).levers.find((l) => l.lever === 'handoff-threshold');
  t('DS-1456 AC12 the Levers table keeps the note', table?.cells.find((x) => x.repo === 'desk-skills')?.share_only, 'local share only');
  w(join(m.configRoot, 'repos', DS, 'config.md'), `${config('bigbenjoman/desk-skills', '`auto`')}| Worker location | \`local\` | \`cloud\` |\n`);
  t('DS-1456 AC11 at plain cloud it reads ineligible', cell(view(m), 'handoff-threshold').state, 'ineligible');
}
// DS-1000 AC4: the daily evaluation still writes the ineligible lever a trial row; the view keeps
// saying why rather than reading it as testing, and a kept lever keeps its result.
{
  const m = machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('finder-model'), evalRow('wrappers')]) } });
  w(join(m.configRoot, 'repos', DS, 'config.md'), `${config('bigbenjoman/desk-skills', '`auto`')}| Worker models | \`default\` | \`default finder=sonnet\` |\n`);
  const c = cell(view(m), 'finder-model');
  t('DS-1000 AC4 an evaluated trial row: the cell still reads ineligible', c.state, 'ineligible');
  t('DS-1000 AC4 an evaluated trial row: its reason is kept apart for the page', c.why, '§3b Worker models already runs its finders on one of sonnet, haiku, so that value would be the baseline');
  t('DS-1000 AC4 an evaluated trial row: an eligible lever keeps its evaluation', cell(view(m), 'wrappers').state, 'trial');
  const k = machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('finder-model', { state: 'adopted' })]) } });
  w(join(k.configRoot, 'repos', DS, 'config.md'), `${config('bigbenjoman/desk-skills', '`auto`')}| Worker models | \`default\` | \`default finder=sonnet\` |\n`);
  t('DS-1000 AC4 a kept lever keeps its result', cell(view(k), 'finder-model').state, 'adopted');
}

// AC7: a repo with no levers row is not enrolled, and waiting on you says how to enrol it.
{
  const m = machine();
  const v = view(m);
  t('AC7 studia-web reads not enrolled', v.repos.find((r) => r.name === 'studia-web').reads, 'not enrolled');
  t('AC7 its board cells read not enrolled', cell(v, 'wrappers', 'studia-web').state, 'not_enrolled');
  const item = v.panels.waiting.items.find((i) => i.repo === 'studia-web');
  t('AC7 waiting on you lists it', item?.text, 'set `auto` in studia-web');
  t('AC7 with the config path', item?.config, join(m.configRoot, 'repos', 'acme__studia-web', 'config.md'));
  t('AC7 a row reading none is listed too', v.panels.waiting.items.find((i) => i.repo === 'ai-agents')?.detail, 'the levers row reads `none`');
  t('AC7 a pinned repo is not', v.panels.waiting.items.some((i) => i.repo === 'desk-skills'), false);
}

// AC8: a line that fails to parse makes only the panels reading its file error, and build.json names it.
{
  const bad = `${DS}/lever-evals.jsonl`;
  const m = machine({ repos: autoRepos, files: { [bad]: `${JSON.stringify(evalRow('wrappers'))}\n{"lever": "memory", "at": \n` } });
  const { view: v, record } = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out: m.out });
  const file = join(m.root, bad);
  t('AC8 the board is error', v.panels.board.state, 'error');
  t('AC8 naming the file and line', `${v.panels.board.errors[0].file}:${v.panels.board.errors[0].line}`, `${file}:2`);
  t('AC8 the guardrails panel, which reads it, is error', v.panels.guardrails.state, 'error');
  t('AC8 the cost panel, whose savings come from it, is error', v.panels.cost.state, 'error');
  t('AC8 panels that do not read it build', j([v.panels.trends.state, v.panels.data_quality.state, v.panels.status.state]), '["empty","empty","ok"]');
  const rec = JSON.parse(readFileSync(m.out + '/build.json', 'utf8'));
  t('AC8 build.json records the same file and line', `${rec.errors[0].file}:${rec.errors[0].line}`, `${file}:2`);
  t('AC8 build.json names the panels', rec.errors[0].panels.includes('board'), true);
  t('AC8 the returned record matches the file', j(record.errors), j(rec.errors));
}

// Per-ticket outcome rows, as phase0-report's ticketRows writes them, in an evaluation's evidence file.
const row = (key, daysAgo, o = {}) => ({
  slug: o.slug ?? DS, batch: null, key, admitted_at: iso(daysAgo * DAY), merged_at: 'merged' in o ? o.merged : iso(daysAgo * DAY - HOUR),
  cost: o.cost ?? 16.8, cost_complete: o.complete ?? true, input: o.input ?? 34_000_000, output: 150_000,
  starts: o.starts ?? 4, denials: o.denials ?? 8, fix_tries: o.fix ?? 0, start_records: o.start_records ?? [{ at: iso(daysAgo * DAY - 10 * MIN), claude_version: '2.4.1', desk_commit: 'abc123' }],
  ...(o.reworked ? { reworked: true } : {}),
  ...(o.excluded ? { excluded: o.excluded } : {}),
});
const evidence = (slug, rows, name = 'evl_2026-11-15_x.jsonl') => ({ [`${slug}/levers-evidence/${name}`]: jsonl(rows) });

// AC9: a ticket whose cost is incomplete is counted out, and its cost never reads 0.
{
  const ZD = 'acme__studia-zendesk';
  const v = view(machine({ repos: autoRepos, files: { ...evidence(ZD, [row('ZD-1', 2, { slug: ZD, cost: 0, complete: false })]), ...evidence(DS, [row('DS-1', 2)]) } }));
  t('AC9 counted in the exclusions', v.panels.data_quality.excluded.cost_incomplete, 1);
  const zd = v.panels.cost.per_repo.find((r) => r.repo === 'studia-zendesk');
  t('AC9 its repo\'s cost is unknown, not 0', zd.usd_per_admitted, null);
  t('AC9 it is still counted as admitted', zd.admitted, 1);
  t('AC9 the week\'s cost leaves it out', v.panels.cost.this_week.usd_per_admitted, 16.8);
  const ledger = view(machine({ repos: autoRepos, files: evidence(DS, [{ ...row('DS-1', 2, { complete: false }), cost: null, log_cost: 12, log_cost_complete: true }]) })).panels;
  t('DS-1622 a ticket whose cost the evaluation read from the usage ledger shows its worker logs\' spend', [ledger.cost.this_week.usd_per_admitted, ledger.data_quality.excluded.cost_incomplete ?? 0].join(' '), '12 0');
  const cost = (await import('../desk/bin/levers-slices.mjs')).overviewSlice(v).cost;
  const why = (w) => `${w.usd_per_admitted}:${w.reasons?.usd_per_admitted ?? ''}`;
  t('DS-1068 AC7 the overview\'s cost per admitted ticket is null with a reason, never 0', j([
    why(cost.per_repo.find((r) => r.repo === 'studia-zendesk')), why(cost.per_repo.find((r) => r.repo === 'ai-agents')), why(cost.weeks_before[0]), why(cost.this_week),
  ]), '["null:tickets admitted, none with their cost recorded","null:no tickets admitted","null:no tickets admitted","16.8:"]');
  // A week whose only ticket recorded its cost but is left out for a pin mismatch: its cost was recorded.
  const pm = view(machine({ repos: autoRepos, files: evidence(DS, [{ ...row('DS-1', 2, { cost: 20 }), pin_mismatch: true, excluded: 'pin_mismatch' }]) })).panels.cost.this_week;
  t('DS-1068 AC7 a week whose costed tickets were all left out says so, not that none recorded a cost', why(pm), 'null:tickets admitted, every one with a cost left out of the figures');
}

// Each repo's rework share this week, cost-weighted, with its data age.
{
  const rw = (key, o) => ({ ...row(key, 2, o), rework_share: o.share, rework_cost: o.rework, rework_by_cause: o.causes, rework_by_class: o.classes });
  const m = machine({ repos: autoRepos, files: evidence(DS, [
    rw('DS-1', { cost: 10, share: 0.4, rework: 4, causes: { 'review round': 3, 'CI red': 1 }, classes: { 'application defect': 4 } }),
    rw('DS-2', { cost: 6, share: 0, rework: 0, causes: {}, classes: {} }),
    rw('DS-3', { cost: 5, complete: false, share: null, rework: 0, causes: {}, classes: {} }),
    row('DS-4', 2, { cost: 2 }),
    // Admitted before this week.
    { ...rw('DS-5', { cost: 9, share: 0.5, rework: 4.5, causes: { conflict: 4.5 }, classes: {} }), admitted_at: iso(9 * DAY) },
  ]) });
  const ev = join(m.root, DS, 'levers-evidence', 'evl_2026-11-15_x.jsonl');
  utimesSync(ev, new Date(NOW - 3 * HOUR), new Date(NOW - 3 * HOUR));
  const v = view(m);
  const ds = v.panels.guardrails.rework.find((r) => r.repo === 'desk-skills');
  t('DS-692 AC2 view.json carries the rework share per repo, cost-weighted over this week\'s tickets', `${ds.share} ${ds.rework_usd} ${ds.usd} ${ds.known} ${ds.unknown} ${ds.admitted}`, '0.25 4 16 2 2 4');
  t('DS-692 AC2 split by cause', j(ds.by_cause), '{"review round":{"usd":3,"share":0.1875},"CI red":{"usd":1,"share":0.0625}}');
  t('DS-692 AC2 with its data age, from the evidence it was read from', `${ds.age.as_of} ${ds.age.age_s} ${ds.age.stale}`, `${iso(3 * HOUR)} 10800 false`);
  const zd = v.panels.guardrails.rework.find((r) => r.repo === 'studia-zendesk');
  t('DS-692 AC2 a repo with no tickets this week has no share, never 0', `${zd.share} ${zd.admitted} ${zd.age.as_of}`, 'null 0 null');
  t('DS-692 AC2 the guardrails panel reads ok on the rework alone', v.panels.guardrails.state, 'ok');
}

// AC10: the same inputs build the same view.json, generated_at aside.
{
  const m = machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers'), evalRow('memory')]), ...evidence(DS, [row('DS-1', 3), row('DS-2', 9)]) } });
  const a = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out: join(m.out, 'a'), generatedAt: NOW });
  const b = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out: join(m.out, 'b'), generatedAt: NOW + 5000 });
  const strip = (f) => readFileSync(f, 'utf8').replace(/"generated_at": "[^"]*"/, '');
  t('AC10 the two files differ', readFileSync(a.files.view, 'utf8') === readFileSync(b.files.view, 'utf8'), false);
  t('AC10 only in generated_at', strip(a.files.view) === strip(b.files.view), true);
}

// AC11 and AC12: each trend metric's series, baseline and callouts; no point before desk recorded.
{
  const rows = Array.from({ length: 30 }, (_, i) => row(`DS-${i + 1}`, i + 1, { cost: 16 + (i % 3) * 0.5, denials: 6, starts: 3, fix: i % 5 === 0 ? 1 : 0 }));
  const v = view(machine({ repos: autoRepos, files: evidence(DS, rows) }));
  const m = v.panels.trends.metrics;
  t('AC11 five metrics, time beside cost and tokens', Object.keys(m).join(','), 'cost,tokens,time,prompts,fixes');
  for (const [k, x] of Object.entries(m)) {
    t(`AC11 ${k}: 30 daily points ending yesterday`, `${x.daily.length} ${x.daily.at(-1).date}`, '30 2026-11-14');
    t(`AC11 ${k}: 6 weekly points ending last week`, `${x.weekly.length} ${x.weekly.at(-1).week}`, '6 2026-11-02');
    t(`AC11 ${k}: 12 monthly points ending this month`, `${x.monthly.length} ${x.monthly.at(-1).month}`, '12 2026-11');
    t(`DS-2034 AC5 ${k}: seven callouts, none of them against before levers`, Object.keys(x.callouts).join(','), 'yesterday,dod_pct,last_week,wow_pct,mtd,mom_pct,to_date');
    t(`AC11 ${k}: every day of the 30 has a point`, x.daily.every((p) => p.value != null), true);
  }
  t('AC11 the cost baseline is the 13 Nov figure, per accepted ticket', `${m.cost.baseline.value} ${m.cost.baseline.basis}`, '17.52 per accepted ticket');
  t('AC11 the tokens baseline', m.tokens.baseline.value, 38881286);
  t('AC11 the prompts baseline is per start: 374 denials over 138 starts', m.prompts.baseline.value, 2.7101);
  t('AC11 the fix tries baseline', m.fixes.baseline.value, 0.13);
  t('AC11 prompts per start yesterday', m.prompts.callouts.yesterday, 2);
  // 1 denial in 1,200 starts the week before, 1 in 1,250 last week: both round to 0.0008, but it is 4% fewer.
  const prompts = (starts) => view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-1', 9, { denials: 1, starts }), row('DS-2', 16, { denials: 1, starts: 1200 })]) })).panels.trends.metrics.prompts;
  const small = prompts(1250);
  t('DS-1068 a small figure is compared with the earlier one unrounded', `${small.weekly.at(-2).value} ${small.callouts.last_week} ${small.callouts.wow_pct}`, '0.0008 0.0008 -4');
  t('DS-1068 and both sides unrounded: the same rate is no change, a little more is more', `${prompts(1200).callouts.wow_pct} ${prompts(1190).callouts.wow_pct}`, '0 0.8');
  t('DS-1068 no point carries its unrounded figure', 'exact' in small.weekly.at(-1), false);
  t('AC11 yesterday\'s cost', m.cost.callouts.yesterday, 16);
  t('AC11 DoD% against the day before', m.cost.callouts.dod_pct, -3);
  t('AC11 the baseline is labelled per accepted ticket', v.baseline.label, 'per accepted ticket');
  t('AC12 desk started recording 30 days ago', m.cost.first_recorded, '2026-10-16');
  t('AC12 months before it are null, never 0', j(m.cost.monthly.slice(0, 9).map((p) => p.value)), j(Array(9).fill(null)));
  t('AC12 October has a point', m.cost.monthly.at(-2).value != null, true);
  const late = view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-1', 3), row('DS-2', 2)]) })).panels.trends.metrics.cost;
  t('AC12 a day before the first record is null', late.daily[0].value, null);
  t('AC12 the series carries the first recorded date', late.first_recorded, '2026-11-12');
  t('AC12 a recorded day with no ticket is null too', late.daily.at(-1).value, null);
}

// AC13: today, with no repo on auto and preflight pinned in desk-skills.
{
  const v = view(machine());
  const l = v.line;
  t('AC13 line state', l.state, 'today');
  t('AC13 on auto and repos', `${l.on_auto} of ${l.repos}`, '0 of 4');
  t('AC13 pinned', j(l.pinned), '[{"lever":"preflight","repo":"desk-skills"}]');
  t('AC13 the board shows preflight pinned', cell(v, 'preflight').state, 'pinned');
  t('AC13 the controller is not running', v.panels.status.controller, 'not running');
  t('AC13 the trends are empty but carry the baseline', `${v.panels.trends.state} ${v.panels.trends.metrics.cost.baseline.value}`, 'empty 17.52');
}

// AC14: two levers testing, the smaller arm 18 of 30, none kept.
{
  const v = view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers', { on: 25, off: 22 }), evalRow('memory', { on: 18, off: 21 })]) } }));
  t('AC14 line', j({ state: v.line.state, testing: v.line.testing, smaller_arm: v.line.smaller_arm }), '{"state":"early","testing":2,"smaller_arm":{"n":18,"min":30}}');
}

// AC15: three kept, two testing, too few tickets to compare with before levers, and one lever waiting on you.
{
  const evals = [
    evalRow('preflight', { state: 'adopted', on: 40, off: 38 }), evalRow('memory', { state: 'adopted', on: 41, off: 39 }), evalRow('failure-class', { state: 'settled', on: 60, off: 55 }),
    evalRow('wrappers', { on: 20, off: 19 }), evalRow('codex', { on: 31, off: 33 }),
  ];
  const log = [
    { v: 1, id: 'a', at: iso(3 * DAY), repo: DS, lever: 'codex', kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'adopt_all_conditions', reason: 'started', eval_id: 'e', evidence_file: 'f' },
    { v: 1, id: 'b', at: iso(DAY), repo: DS, lever: 'codex', kind: 'needs_you', actor: 'controller', reason_code: 'own_step_error', reason: 'codex frozen after 2 reverts' },
    { v: 1, id: 'c', at: iso(9 * DAY), repo: DS, lever: 'wrappers', kind: 'needs_you', actor: 'controller', reason_code: 'own_step_error', reason: 'spent' },
    { v: 1, id: 'd', at: iso(8 * DAY), repo: DS, lever: 'wrappers', kind: 'override', actor: 'ben', reason_code: 'ben_override', reason: 'answered' },
  ];
  // Last week is Monday 2 to Sunday 8 November.
  const rows = [row('DS-1', 10), row('DS-2', 11), row('DS-3', 12)];
  const repos = REPOS.map((r) => (r.slug === DS ? { ...r, levers: '`auto` `trial:codex`' } : r));
  const v = view(machine({ repos, files: { [`${DS}/lever-evals.jsonl`]: jsonl(evals), [`${DS}/levers.jsonl`]: jsonl(log), ...evidence(DS, rows) } }));
  const { state, compared, kept, testing, needs_you } = v.line;
  t('AC15 line', j({ state, compared: [compared.repo, compared.state, compared.before.costed], kept, testing, needs_you }), '{"state":"needs_you","compared":["desk-skills","too_few",3],"kept":3,"testing":2,"needs_you":1}');
  t('AC15 the answered item is not counted', v.panels.waiting.items.filter((i) => i.kind === 'lever').map((i) => i.text).join(), 'codex frozen after 2 reverts');
  t('AC15 the change list holds this week\'s changes only', v.panels.changes.events.map((e) => e.kind).join(), 'transition');
}

// DS-1069 AC5 with DS-1195: a recount that leaves a trial under half its tickets is decided by counting it
// on today's code or turning it off, never by testing it again, on the Overview line and the lever page.
{
  const P = await import('../desk/bin/levers-page.mjs');
  const log = [
    { v: 1, id: 'a', at: iso(3 * DAY), repo: DS, lever: 'codex', kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'adopt_all_conditions', reason: 'started', eval_id: 'e', evidence_file: 'f' },
    { v: 1, id: 'b', at: iso(DAY), repo: DS, lever: 'codex', kind: 'needs_you', actor: 'levers-evaluate', reason_code: 'recount_review', lever_state: 'trial', before: { on: 20, off: 19 }, after: { on: 8, off: 9 }, changed_files: [], reason: 'codex is on trial; count it on today\'s code or turn it off' },
  ];
  const v = view(machine({ repos: autoRepos, files: { [`${DS}/levers.jsonl`]: jsonl(log) } }));
  const item = v.panels.waiting.items.find((i) => i.kind === 'lever' && i.lever === 'codex');
  t('DS-1069 AC5 a trial recount offers the accept-reset command and turning it off', j(item?.choices), j([{ choice: 'accept-reset', command: 'node ~/.claude/desk/bin/levers-evaluate.mjs --recount --accept-reset' }, { choice: 'off', command: 'levers decide desk-skills codex off' }]));
  const html = P.renderPages(v);
  t('DS-1069 AC5 the Overview line names both commands and not trial', [html['index.html'].includes('levers-evaluate.mjs --recount --accept-reset'), html['index.html'].includes('levers decide desk-skills codex off'), html['index.html'].includes('codex trial')].join(), 'true,true,false');
  t('DS-1069 AC5 the lever page offers counting it on today’s code', [(html['lever-codex.html'] ?? '').includes('Count it on today’s code'), (html['lever-codex.html'] ?? '').includes('It also counts on today’s code every other trial a recount is holding, in every repo')].join(), 'true,true');
}

// DS-2035: each lever has one card in a repo for everything open on it, with its latest check, and a lever
// testing more than two arms each arm's; a pair trial keeps a card of its own.
{
  const P = await import('../desk/bin/levers-page.mjs');
  const ask = (id, daysAgo, o) => ({ v: 1, id, at: iso(daysAgo * DAY), repo: DS, kind: 'needs_you', actor: 'levers-evaluate', ...o });
  const cards = (v) => v.panels.waiting.items.filter((i) => i.kind === 'lever');
  const text = (h) => h.replace(/<[^>]+>/g, '');
  const verdict = (pages) => pages['index.html'].split('<section class="verdict"')[1].split('</section>')[0];
  const build = (levers, log, evals = []) => view(machine({ repos: REPOS.map((r) => (r.slug === DS ? { ...r, levers } : r)), files: { [`${DS}/levers.jsonl`]: jsonl(log), [`${DS}/lever-evals.jsonl`]: jsonl(evals) } }));

  // A trial held for harm, then a recount that would leave it under half its tickets.
  const two = [
    ask('h', 2, { lever: 'memory', reason_code: 'held_for_harm', reason: 'memory in desk-skills is held for harm: fix tries read worse' }),
    ask('r', 1, { lever: 'memory', reason_code: 'recount_review', lever_state: 'trial', reason: 'memory is on trial; count it on today\'s code or turn it off' }),
  ];
  const held = { ...evalRow('memory', { on: 45, off: 41 }), reason_code: 'adopt_conditions_unmet', reason: 'cost ratio 0.98× does not rule out 1.05×' };
  const v = build('`auto`', two, [held]);
  const [card, ...rest] = cards(v);
  t('DS-2035 AC1 two open items on one lever are one card', j([card.lever, rest.length, v.panels.waiting.items.filter((i) => i.kind === 'lever').length, v.line.needs_you]), '["memory",0,1,1]');
  t('DS-2035 AC2 it holds both questions, newest first, since the oldest was asked', j([card.asks.map((a) => a.reason_code), card.since]), j([['recount_review', 'held_for_harm'], iso(2 * DAY)]));
  t('DS-2035 AC2 and every choice of either, once', j(card.choices.map((c) => c.choice)), '["accept-reset","off","trial"]');
  t('DS-2035 it carries its latest check', j(card.check), j({ at: held.at, decision: 'hold', reason: held.reason }));
  const pages = P.renderPages(v);
  const top = verdict(pages);
  t('DS-2035 AC1 the overview lists it once, and says one needs you', j([(top.match(/<li><span class="g s-needs">/g) ?? []).length, top.includes('1 needs you')]), '[1,true]');
  t('DS-2035 the overview card gives the latest check and its reason', text(top).includes('Latest check, 15 Nov: Held. Cost ratio 0.98× does not rule out 1.05×.'), true);
  const panel = pages['lever-memory.html'].split('id="decide-memory-desk-skills"')[1]?.split('</section>')[0] ?? '';
  t('DS-2035 AC2 the open card reads both questions', two.every((a) => panel.includes(a.reason.slice(1).replace('\'', '&#39;'))), true);
  t('DS-2035 AC2 and gives each choice its command', card.choices.every((c) => panel.includes(`data-copy="${c.command}"`)), true);
  t('DS-2035 AC2 saying which commands answer them all', text(panel).includes('A levers decide command answers both questions, and any other answers only its own.'), true);

  // AC5: both arms past the minimum, and the latest check held it.
  t('DS-2035 AC5 the overview says the lever was held and why', text(top).includes('memory has enough tickets, 45 with it on and 41 with it off, but the latest check held it: cost ratio 0.98× does not rule out 1.05×.'), true);
  t('DS-2035 AC5 no page calls it ready', Object.values(pages).some((h) => /Ready to decide|is ready to decide|decides at the next check/.test(h)), false);
  t('DS-2035 AC5 the Levers table says held too', text(pages['levers.html']).includes('The latest check held it: cost ratio 0.98× does not rule out 1.05×.'), true);
  const short = P.renderPages(build('`auto`', [], [{ ...held, n: { on: 45, off: 29 } }]));
  t('DS-2035 AC5 one short of the minimum is still nearest a decision, not held', j([text(verdict(short)).includes('memory is nearest a decision: 29 of 30'), verdict(short).includes('held it')]), '[true,false]');
  const unweighed = P.renderPages(build('`auto`', [], [{ ...held, reason_code: 'not_evaluated', reason: 'memory is not enrolled in desk-skills\'s trials' }]));
  t('DS-2035 AC5 a row that weighed nothing held nothing', j([text(verdict(unweighed)).includes('memory is ready to decide'), Object.values(unweighed).some((h) => h.includes('held it'))]), '[true,false]');

  // AC4: a worker model lever with an arm held, one stopped for harm and one never weighed.
  const [a, b] = (await import('../desk/bin/lever-registry.mjs')).REGISTRY['worker-model'].values.filter((x) => x !== 'config');
  const arm = (decision, reason) => ({ decision, reason_code: 'x', reason });
  const wm = (o) => ({ ...evalRow('worker-model', { on: 45, off: 41 }), ...o });
  const stopped = { v: 1, id: 's', at: iso(3 * DAY), repo: DS, lever: 'worker-model', kind: 'arm_stop', arm: b, actor: 'levers-evaluate', reason_code: 'arm_stopped_for_harm', state_id: null, eval_id: 'evl_old', reason: 'stopped. The other arms keep drawing' };
  const armed = build('`auto` `trial:worker-model`', [stopped, ask('w', 1, { lever: 'worker-model', reason_code: 'held_for_harm', reason: 'worker-model is held for harm' })], [
    wm({ at: iso(3 * DAY), eval_id: 'evl_old', reason: 'older', values: { [a]: arm('hold', 'older sonnet reason'), [b]: arm('hold', 'acceptance reads worse on the lever\'s arm') } }),
    wm({ at: iso(2 * HOUR), eval_id: 'evl_new', reason: `${a} against config: cost does not rule out 1.05×`, values: { [a]: arm('hold', 'cost does not rule out 1.05×') } }),
  ]);
  t('DS-2035 AC4 each arm has its latest result and reason, a stopped one the check that stopped it', j(cards(armed)[0].arms), j([
    { arm: 'config', baseline: true }, { arm: a, at: iso(2 * HOUR), decision: 'hold', reason: 'cost does not rule out 1.05×' },
    { arm: b, at: iso(3 * DAY), decision: 'stopped', reason: 'acceptance reads worse on the lever\'s arm' }]));
  t('DS-2035 AC4 the overview card reads each arm\'s line, its reason once', j([...verdict(P.renderPages(armed)).split('<ul class="checks">')[1].split('</ul>')[0].matchAll(/<li>(.*?)<\/li>/g)].map((m) => text(m[1]))), j([
    'Latest check, 15 Nov: Held.', 'config: The baseline the other arms are measured against.', `${a}: Still testing, 15 Nov. Cost does not rule out 1.05×.`, `${b}: Stopped for harm, 12 Nov. Acceptance reads worse on the lever&#39;s arm.`]));
  const wrapped = `would adopt (${a} against config: cost fell), but a trip held for your call is open on it`;
  const trip = cards(build('`auto` `trial:worker-model`', [ask('w', 1, { lever: 'worker-model', reason_code: 'trip_held', reason: 'a trip is held' })], [wm({ reason_code: 'trip_held', reason: wrapped, values: { [a]: arm('adopt', 'cost fell') } })]))[0];
  t('DS-2035 AC4 a hold that quotes an arm\'s reason still says why the lever was held', j(P.checkLines(trip, 'UTC').filter((l) => l.head !== 'config' && l.head !== b).map((l) => l.text)), j([`Held. W${wrapped.slice(1)}.`, 'Keep it, 15 Nov. Cost fell.']));
  const threshold = cards(build('`auto`', [ask('t', 1, { lever: 'handoff-threshold', reason_code: 'held_for_harm', reason: 'held' })]))[0];
  t('DS-2035 AC4 an arm no check has weighed says there is no result', j(P.checkLines(threshold, 'UTC').map((l) => `${l.head}: ${l.text}`)), j(['config: The baseline the other arms are measured against.', '20: No result yet.', '30: No result yet.', '45: No result yet.']));
  t('DS-2035 a trial drawing two arms has no arm lines', cards(build(`\`auto\` \`trial:worker-model=${a}\``, [ask('w', 1, { lever: 'worker-model', reason_code: 'held_for_harm', reason: 'held' })]))[0].arms, undefined);
}

// An auto repo whose lever log cannot be read as far as the assignment's item is one item saying the
// repo cannot be assigned trial arms.
{
  const items = (v) => v.panels.waiting.items.filter((i) => i.kind === 'lever' && i.repo === 'desk-skills').map((i) => i.text);
  const override = { v: 1, id: 'a', at: iso(DAY), repo: DS, lever: 'memory', kind: 'override', to: 'reverted', actor: 'ben', reason_code: 'ben_override', reason: 'off' };
  const written = { v: 1, id: 'b', at: iso(MIN), repo: DS, kind: 'needs_you', actor: 'levers-auto', reason_code: 'state_unreadable', reason: 'desk-skills cannot be assigned trial arms: written' };
  const torn = items(view(machine({ repos: autoRepos, files: { [`${DS}/levers.jsonl`]: jsonl([override, '{ torn', written]) } })));
  t('unassignable: a line that does not parse is one item', j(torn), j(['desk-skills cannot be assigned trial arms: line 2 of its lever log does not parse; tickets get the levers row\'s named levers alone until it is fixed']));
  const m = machine({ repos: autoRepos });
  mkdirSync(join(m.root, DS, 'levers.jsonl'), { recursive: true });
  const dir = items(view(m));
  t('unassignable: a log that cannot be opened is one item', j([dir.length, /^desk-skills cannot be assigned trial arms: its lever log cannot be read/.test(dir[0])]), '[1,true]');
  t('unassignable: the item the assignment wrote, when it can be read, is not listed twice', j(items(view(machine({ repos: autoRepos, files: { [`${DS}/levers.jsonl`]: jsonl([override, written]) } })))), j([written.reason]));
  const pinned = machine();
  mkdirSync(join(pinned.root, DS, 'levers.jsonl'), { recursive: true });
  t('unassignable: a repo not on auto is not told it cannot be assigned', items(view(pinned)).length, 0);
}

// The baseline file's total block, as phase0-report prints it.
{
  const { base: b, error } = V.readBaseline(join(machine().root, DS, 'phase0-baseline-2026-11-13.txt'));
  t('baseline: reads without error', error, null);
  t('baseline: window', `${b.window.from} ${b.window.to}`, '2026-11-06T15:23:07.463Z 2026-11-13T15:23:07.463Z');
  t('baseline: per accepted ticket', `${b.cost} ${b.input_tokens} ${b.output_tokens} over ${b.tickets_costed} of ${b.accepted}`, '17.52 38881286 174824 over 24 of 24');
  t('baseline: fix tries, denials and starts', `${b.fix_tries} ${b.denials} ${b.starts}`, '0.13 374 138');
}

// A baseline file that is not the report errors the panels reading it, never reads as no baseline.
{
  const m = machine({ files: { [`${DS}/phase0-baseline-2026-11-13.txt`]: 'not a report\n', ...evidence(DS, [row('DS-1', 2)]) } });
  const v = view(m);
  const file = join(m.root, DS, 'phase0-baseline-2026-11-13.txt');
  t('baseline error: trends, cost and status are error', j([v.panels.trends.state, v.panels.cost.state, v.panels.status.state]), '["error","error","error"]');
  t('baseline error: naming the file', v.panels.trends.errors[0].file, file);
  t('baseline error: the line is broken', v.line.state, 'broken');
  t('baseline error: the data-quality panel, which does not read it, builds', v.panels.data_quality.state, 'ok');
}

// A malformed levers row errors its repo's column, and is not offered as an enrolment to make.
{
  const bad = REPOS.map((r) => (r.slug === 'acme__ai-agents' ? { ...r, levers: '`none` `preflight`' } : r));
  const m = machine({ repos: bad });
  const v = view(m);
  const col = v.repos.find((r) => r.name === 'ai-agents');
  t('config error: its column is error', `${col.column} ${col.reads}`, 'error levers row unreadable');
  t('config error: naming the config and its row', `${col.errors[0].file}:${col.errors[0].line}`, `${join(m.configRoot, 'repos', 'acme__ai-agents', 'config.md')}:12`);
  t('config error: not listed as waiting to enrol', v.panels.waiting.items.some((i) => i.repo === 'ai-agents'), false);
  t('config error: the other columns build', v.repos.find((r) => r.name === 'desk-skills').column, 'ok');
  const g = [{ name: 'fix_tries_ratio', scope: 'repo', est: 1.9, lo90: 1.3, hi90: 2.6, margin: 1.25, p_worse: 0.95 }];
  const badDs = REPOS.map((r) => (r.slug === DS ? { ...r, levers: '`none` `auto`' } : r));
  const ev = view(machine({ repos: badDs, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers', { guardrails: g })]) } }));
  t('config error: an evaluated lever keeps its guardrails', j(ev.panels.guardrails.rows.map((r) => `${r.lever} ${r.status}`)), '["wrappers breached"]');
  t('config error: a lever with no evaluation is error', cell(ev, 'memory').state, 'error');
  // One span holding `auto none` passes the config reader; desk-env's leverRow reads it as all off.
  const oneSpan = view(machine({ repos: REPOS.map((r) => (r.slug === DS ? { ...r, levers: '`auto none`' } : r)) }));
  const ds = oneSpan.repos.find((r) => r.name === 'desk-skills');
  t('config error: one span mixing none and auto is error, not auto', `${ds.column} ${ds.reads}`, 'error levers row unreadable');
  t('config error: and names why', /cannot sit beside/.test(ds.errors[0].message), true);
  t('config error: and is not counted on auto', oneSpan.panels.status.on_auto, 0);
}

// The per accepted ticket trends read merged tickets only; the cost panel stays per admitted.
{
  const rows = [row('DS-1', 10), row('DS-2', 11), row('DS-3', 12, { cost: 0, merged: null }), row('DS-4', 12, { cost: 2, merged: null, fix: 4 })];
  const v = view(machine({ repos: autoRepos, files: evidence(DS, rows) }));
  const m = v.panels.trends.metrics;
  t('merged only: last week\'s cost leaves out tickets not merged', m.cost.callouts.last_week, 16.8);
  t('merged only: and its fix tries', m.fixes.callouts.last_week, 0);
  t('merged only: the cost panel counts every admitted ticket', v.panels.cost.weeks_before[0].admitted + v.panels.cost.weeks_before[1].admitted, 4);
}

// A ticket in several levers' evidence files is one row, its ticket-level fields from the newest
// evaluation's copy, and never a lever's own exclusion: the cost panel leaves out only a ticket-wide reason
// (a pin mismatch, an incomplete cost).
{
  const rows = [row('DS-1', 2, { cost: 10 }), row('DS-2', 2, { cost: 20 }), row('DS-3', 2, { cost: 30 })];
  const m = machine({ repos: autoRepos, files: {
    ...evidence(DS, rows, 'evl_2026-11-14_a.jsonl'),
    // The last file by name, as a lever whose own code changed writes it: every ticket fp_reset.
    ...evidence(DS, rows.map((r) => ({ ...r, excluded: 'fp_reset' })), 'evl_2026-11-14_wrappers.jsonl'),
    ...evidence(DS, [{ ...row('DS-4', 2, { cost: 99 }), pin_mismatch: true, excluded: 'pin_mismatch' }], 'evl_2026-11-14_b.jsonl'),
  } });
  const v = view(m);
  t('dedupe: a lever\'s fp_reset leaves no ticket out of the cost panel, and a pin mismatch is still left out', v.panels.cost.this_week.usd_per_admitted, 20);
  t('dedupe: the data quality tally counts ticket-wide reasons only', j(v.panels.data_quality.excluded), '{"cost_incomplete":0,"pin_mismatch":1,"cloud usage missing":0,"other":0}');
  t('dedupe: each ticket once', v.panels.data_quality.tickets, 4);
  // The evidence holds a ticket still open for acceptance alone.
  const withOpen = view(machine({ repos: autoRepos, files: evidence(DS, [...rows, { ...row('DS-5', 2, { cost: 1, merged: null }), open: true }, { ...row('DS-6', 2, { complete: false, merged: null }), open: true }]) })).panels;
  t('DS-2031 an open ticket is in no cost, count or exclusion', j([withOpen.cost.this_week.usd_per_admitted, withOpen.data_quality.tickets, withOpen.data_quality.excluded.cost_incomplete]), '[20,3,0]');
  // An older evaluation's copy sorts after the newer one by name: the newer copy still wins.
  const m2 = machine({ repos: autoRepos, files: {
    ...evidence(DS, [row('DS-1', 2, { cost: 12 })], 'evl_new.jsonl'),
    ...evidence(DS, [row('DS-1', 2, { cost: 0, complete: false, merged: null })], 'evl_old.jsonl'),
  } });
  const ev = (n) => join(m2.root, DS, 'levers-evidence', n);
  utimesSync(ev('evl_old.jsonl'), new Date(NOW - 2 * DAY), new Date(NOW - 2 * DAY));
  utimesSync(ev('evl_new.jsonl'), new Date(NOW - HOUR), new Date(NOW - HOUR));
  t('dedupe: the newest evaluation\'s copy of a ticket wins, not the last file read', view(m2).panels.cost.this_week.usd_per_admitted, 12);
}

// The per accepted ticket trends are keyed by the day each ticket merged, so a slow ticket counts on
// the day it finished rather than pulling its admission day up after the fact.
{
  const slow = { ...row('DS-1', 4, { cost: 40, fix: 2 }), merged_at: iso(1 * DAY) };
  const v = view(machine({ repos: autoRepos, files: evidence(DS, [slow, row('DS-2', 1, { cost: 10 })]) }));
  const m = v.panels.trends.metrics;
  t('merge day: yesterday counts the slow ticket that merged yesterday', m.cost.callouts.yesterday, 25);
  t('merge day: and its fix tries', m.fixes.callouts.yesterday, 1);
  t('merge day: the day it was admitted has no point', m.cost.daily.at(-4).value, null);
  t('merge day: the trends say how many tickets each callout is over', j(m.cost.counts), '{"yesterday":2,"last_week":0,"mtd":2,"to_date":2}');
  t('merge day: the trends name their window', j([m.cost.keyed_by, m.cost.first_recorded]), '["merged_at","2026-11-11"]');
}

// The change list: an evidence_incomplete event carries what was not recorded, by ticket and file name
// rather than absolute path, and one repo's per-lever copies of it on one day are one event naming each
// lever.
{
  const st = '/home/x/.desk-autopilot/bigbenjoman__desk-skills';
  const missing = [`${st}/post-merge.jsonl (its latest scan is incomplete)`, `${st}/workers/DS-261.runs.jsonl`, `${st}/workers/DS-262.runs.jsonl`, `${st}/workers/DS-263.findings.jsonl`];
  const inc = (lever, at) => ({ v: 1, id: `i-${lever}-${at}`, at, repo: DS, lever, kind: 'evidence_incomplete', actor: 'levers-auto', reason_code: 'evidence_incomplete', eval_id: `evl_${lever}`, missing, reason: `${lever}: nothing adopts while outcome files are missing: ${missing.join(', ')}` });
  const log = [inc('wrappers', iso(2 * DAY)), inc('memory', iso(2 * DAY + MIN)), inc('codex', iso(2 * DAY + 2 * MIN)), inc('memory', iso(3 * DAY)),
    { v: 1, id: 't', at: iso(2 * DAY), repo: DS, lever: 'wrappers', kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'row_change' },
    { v: 1, id: 't2', at: iso(2 * DAY), repo: DS, lever: 'memory', kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'row_change' }];
  const v = view(machine({ repos: autoRepos, files: { [`${DS}/levers.jsonl`]: jsonl(log), [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers')]) } }));
  const all = v.panels.changes.all;
  const incs = all.filter((e) => e.kind === 'evidence_incomplete');
  t('changes: one evidence_incomplete event per repo per day', incs.length, 2);
  t('changes: naming each lever it was recorded for', j(incs[0].levers), '["codex","memory","wrappers"]');
  t('changes: a merged event cites no one lever\'s evaluation', incs[0].evidence, null);
  t('changes: a single one keeps its lever', j([incs[1].levers, incs[1].lever]), '[["memory"],"memory"]');
  t('changes: what was not recorded, by ticket and file name', j(incs[0].missing), j([
    { what: 'a review round’s findings weren’t recorded', tickets: ['DS-261', 'DS-262'] },
    { what: 'no review findings were recorded', tickets: ['DS-263'] },
    { what: 'the post-merge watch’s latest scan didn’t finish', files: ['post-merge.jsonl'] },
  ]));
  t('changes: no absolute path is carried', JSON.stringify(incs[0].missing).includes('/home/x'), false);
  t('changes: decisions are never merged', all.filter((e) => e.kind === 'transition').length, 2);
}

// A lever an auto repo's config rules out says so as a short status, its rationale kept beside it.
{
  const v = view(machine({ repos: autoRepos }));
  const qh = cell(v, 'question-handling');
  t('preconditions: question handling without the ledger is ineligible', qh.state, 'ineligible');
  t('preconditions: with a short status', qh.status, 'needs ledger on');
  t('preconditions: and the rationale kept', qh.why, 'its asks and what they cost are read from the ticket ledger');
  const { REGISTRY } = await import('../desk/bin/lever-registry.mjs');
  t('preconditions: every precondition has a short status', Object.values(REGISTRY).flatMap((l) => l.preconditions).every((p) => typeof p.status === 'string' && p.status.length <= 32), true);
}

// An unrecorded sample size is never worded as 0.
{
  t('no n: the effect label', V.effectView({ lo90: -0.7, hi90: -0.4 }, null, 30).label, 'too early: sample not recorded, needs 30');
  t('no n: the cost label', V.costView({ lo90: 0.9, hi90: 1.0 }, null, 30).label, 'too early: sample not recorded, needs 30');
}

// The quality-risk cap is the registry's.
t('overhead: the quality-risk cap', view(machine()).panels.overhead.quality_risk_cap, 0.3);

// DS-709 AC14: a build run while another holds the Levers build lock waits for it, then builds.
{
  const { tryLock, unlock } = await import('../desk/bin/dir-lock.mjs');
  const { spawn } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const out = V.leversDir();
  mkdirSync(out, { recursive: true });
  t('AC14 the lock is taken as a supervisor\'s build would', tryLock(V.buildLock(out)), true);
  const child = spawn('node', [join(dirname(new URL(import.meta.url).pathname), '..', 'desk', 'bin', 'levers-view.mjs'), 'build'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stdout.on('data', (d) => { said += d; });
  const exited = new Promise((res) => child.on('exit', (code) => res(code)));
  await new Promise((res) => setTimeout(res, 1500));
  t('AC14 nothing is written while the other build holds the lock', existsSync(join(out, 'view.json')), false);
  unlock(V.buildLock(out));
  const code = await exited;
  t('AC14 once it lets go, the build runs and exits 0', j([code, existsSync(join(out, 'view.json')), existsSync(join(out, 'build.json'))]), j([0, true, true]));
  t('AC14 and says where it wrote', said.startsWith(`levers-view: wrote ${join(out, 'view.json')} and ${join(out, 'build.json')}`), true);
}

// DS-709 AC14, in this process (where no exit handler stands in for build letting go): build takes the
// lock, so one held here makes it wait and give up, and a build that ran has let go of it before returning.
{
  const { tryLock, unlock } = await import('../desk/bin/dir-lock.mjs');
  const { existsSync } = await import('node:fs');
  const m = machine({ repos: autoRepos });
  const out = join(m.out, 'inproc');
  mkdirSync(out, { recursive: true });
  tryLock(V.buildLock(out));
  let refused = '';
  try { V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out, waitMs: 200 }); } catch (e) { refused = e.message; }
  t('AC14 a build waits on the lock another build holds, then gives up writing nothing', j([refused.startsWith('another Levers build'), existsSync(join(out, 'view.json'))]), j([true, false]));
  unlock(V.buildLock(out));
  V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out });
  t('AC14 a build that ran has let go of the lock before it returns', j([existsSync(join(out, 'view.json')), existsSync(V.buildLock(out))]), j([true, false]));
}

// One small slice per Levers page.
{
  const { readdirSync, statSync, existsSync } = await import('node:fs');
  const S = await import('../desk/bin/levers-slices.mjs');
  const { REGISTRY } = await import('../desk/bin/lever-registry.mjs');
  const tr = (at, lever, o = {}) => ({ v: 1, id: `t-${lever}-${at}`, at, repo: DS, lever, kind: o.kind ?? 'transition', from: o.from ?? 'off', to: o.to ?? 'trial', actor: 'controller', reason_code: 'adopt_all_conditions' });
  const claude = (at, to) => ({ kind: 'claude', at, from: '2.4.0', to, ticket: 'DS-1', session: 's' });
  const logs = (entries) => (r) => (r.slug === DS ? { log: { entries, window_days: 7 }, error: null } : { log: null, error: null });

  // AC1: one file per page under view/, each with v, generated_at and the input ages; view.json still written.
  {
    const m = machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers')]) } });
    mkdirSync(join(m.out, 'view'), { recursive: true });
    writeFileSync(join(m.out, 'view', 'lever-gone.json'), '{}\n');
    writeFileSync(join(m.out, 'view', 'trends-gone.json'), '{}\n');
    writeFileSync(join(m.out, 'view', 'changes-1.json'), '{}\n');
    const { files } = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out: m.out, generatedAt: NOW });
    const names = readdirSync(join(m.out, 'view')).sort();
    const want = ['overview.json', 'levers.json', 'trends.json', ...['desk-skills', 'ai-agents', 'studia-web', 'studia-zendesk'].map((r) => `trends-${r}.json`), ...Object.keys(REGISTRY).map((l) => `lever-${l}.json`)];
    t('DS-1068 AC1 a file per page and per lever', want.every((n) => names.includes(n)), true);
    t('DS-1068 AC1 a lever or repo the view no longer has loses its file; the changes slices are left alone', j([names.includes('lever-gone.json'), names.includes('trends-gone.json'), names.includes('changes-1.json')]), '[false,false,true]');
    const heads = want.map((n) => JSON.parse(readFileSync(join(m.out, 'view', n), 'utf8')));
    t('DS-1068 AC1 each carries v, generated_at and the input ages', heads.every((s) => s.v === V.VERSION && s.generated_at === new Date(NOW).toISOString() && s.inputs?.supervisor?.length === 4 && 'evaluation' in s.inputs), true);
    t('DS-1068 AC1 view.json is still written', existsSync(files.view), true);
    t('DS-1068 AC1 build returns the slice files', files.slices.length, want.length);
  }

  // AC2 and AC6: markers inside each chart's window, at most 5, one per point with a count; the weeks and
  // months mark lever changes only.
  {
    const day = (d, h = 0) => iso(d * DAY - h * HOUR);
    const log = [
      tr(day(2), 'wrappers'), tr(day(2, 2), 'memory'), tr(day(4), 'codex'), tr(day(6), 'effort'), tr(day(9), 'preflight'),
      tr(day(12), 'ledger'), tr(day(20), 'wrappers', { kind: 'trip', from: 'trial', to: 'reverted' }), tr(day(45), 'memory', { from: 'trial', to: 'reverted' }),
      { v: 1, id: 'ei', at: day(3), repo: DS, lever: 'memory', kind: 'evidence_incomplete', actor: 'levers-auto', reason_code: 'evidence_incomplete' },
    ];
    const v = view(machine({ repos: autoRepos, files: { [`${DS}/levers.jsonl`]: jsonl(log), ...evidence(DS, [row('DS-1', 3)]) } }), { changeLogs: logs([claude(day(5), '2.4.1'), claude(day(13), '2.4.2')]) });
    const slice = S.trendsSlice(v);
    const m = { ...slice.metrics.cost, markers: slice.markers, markers_left_out: slice.markers_left_out };
    const d = m.markers.daily;
    t('DS-1068 AC2 at most 5 markers on the 30 days', d.length, 5);
    t('DS-1068 AC2 the newest kept, oldest first', d.map((x) => x.date).join(), '2026-11-06,2026-11-09,2026-11-10,2026-11-11,2026-11-13');
    t('DS-1068 AC2 two changes on one day are one marker with a count', j([d.at(-1).count, d.at(-1).items.map((i) => i.lever)]), '[2,["memory","wrappers"]]');
    t('DS-1068 AC2 the 30 days mark Claude Code updates', d.find((x) => x.date === '2026-11-10')?.kinds.join(), 'claude');
    t('DS-1068 AC2 and say how many were left out: 8 days in the window, the change 45 days ago not among them', m.markers_left_out.daily, 3);
    t('DS-1068 AC2 nor anything that is not a lever changing', d.some((x) => x.kinds.includes('evidence_incomplete')), false);
    const w = m.markers.weekly;
    t('DS-1068 AC6 the weeks hold lever changes only, one per week with a count', w.map((x) => `${x.week}:${x.count}:${x.kinds.join('+')}`).join(), '2026-09-28:1:transition,2026-10-26:1:trip,2026-11-02:2:transition');
    t('DS-1068 AC6 this week, which has no point, is not marked', w.some((x) => x.week === '2026-11-09'), false);
    t('DS-1068 AC6 the months too', m.markers.monthly.map((x) => `${x.month}:${x.count}:${x.kinds.join('+')}`).join(), '2026-10:2:transition+trip,2026-11:6:transition');
    t('DS-1068 AC2 the overview chart carries the same markers', j(S.overviewSlice(v).chart.markers), j(m.markers));
    // DS-1069 AC3: the Overview draws the weeks beside the months, so the two share one budget of 5.
    const busy = structuredClone(v);
    busy.panels.changes.all = [...(v.panels.changes.all ?? []), ...[...m.weekly.map((p) => p.week), ...m.monthly.map((p) => `${p.month}-15`)]
      .map((d, i) => ({ at: `${d}T12:00:00.000Z`, kind: 'transition', lever: 'codex', repo: 'desk-skills', from: 'off', to: 'trial', id: `x${i}` }))];
    const both = (mk) => mk.weekly.length + mk.monthly.length;
    const ov = S.overviewSlice(busy).chart.markers;
    t('DS-1069 AC3 a busy 6 weeks · 12 months: Trends marks more than 5, the Overview 5 in all, the weeks first',
      `${both(S.trendsSlice(busy).markers) > 5} ${both(ov)} ${ov.weekly.length}`, 'true 5 5');
  }
  {
    // In the week of 2 Nov, which has a weekly point, so the weeks would mark them if they took them.
    const pr = { kind: 'pr', at: iso(9 * DAY), pr: 9, ticket: 'DS-9', title: 'x', sha: 'a', paths: [] };
    const cfg = { kind: 'config', at: iso(10 * DAY), row: 'Worker models', from: [], to: ['opus'] };
    const mk = S.trendsSlice(view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-1', 3)]) }), { changeLogs: logs([pr, cfg]) })).markers;
    t('DS-1068 AC2 the 30 days mark worker-facing PRs and settings changes too', mk.daily.map((x) => `${x.date}:${x.kinds.join()}`).join(), '2026-11-05:config,2026-11-06:pr');
    t('DS-1068 AC6 but the weeks and months do not', `${mk.weekly.length} ${mk.monthly.length}`, '0 0');
  }
  {
    // One freeze, written to all four repos' logs with its own id in each: one change, one marker of 1.
    const at = iso(8 * DAY);
    const fz = (slug) => ({ v: 1, id: `fz-${slug}`, at, repo: '*', kind: 'freeze', actor: 'ben', reason_code: 'freeze', reason: 'holiday week' });
    const files = Object.fromEntries(REPOS.map((r) => [`${r.slug}/levers.jsonl`, jsonl([fz(r.slug)])]));
    const v = view(machine({ repos: autoRepos, files: { ...files, ...evidence(DS, [row('DS-1', 3)]) } }));
    t('DS-1068 AC2 a machine-wide freeze is one change, not one per repo', v.panels.changes.all.filter((e) => e.kind === 'freeze').length, 1);
    const mk = S.trendsSlice(v).markers;
    t('DS-1068 AC2 and one marker counting 1 on every chart', ['daily', 'weekly', 'monthly'].map((r) => mk[r].map((x) => `${x.count}:${x.items.length}`).join()).join(' '), '1:1 1:1 1:1');
  }

  // AC3: the verdict names the lever nearest a decision, counts the reverted ones and never hides a
  // breached check.
  {
    const evals = [evalRow('wrappers', { on: 25, off: 22 }), evalRow('memory', { on: 18, off: 21 }), evalRow('codex', { state: 'reverted', on: 31, off: 30 }), evalRow('preflight', { state: 'adopted', on: 40, off: 41 })];
    const rows = Array.from({ length: 10 }, (_, i) => row(`DS-${i + 1}`, i + 2, { fix: i < 3 ? 1 : 0 }));
    const v = view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl(evals), ...evidence(DS, rows) } }));
    const verdict = S.overviewSlice(v).verdict;
    t('DS-1068 AC3 the most advanced lever is named, not the least', j([verdict.lead.lever, verdict.lead.n, verdict.lead.min]), '["wrappers",22,30]');
    t('DS-1068 AC3 the reverted levers are counted', j([verdict.reverted, verdict.reverted_levers]), '[1,["codex"]]');
    t('DS-1068 AC3 testing and kept', `${verdict.testing} ${verdict.kept}`, '2 1');
    const fixes = v.panels.trends.metrics.fixes;
    t('DS-2034 AC6 fix tries at 0.30 against 0.13 before levers: no limit and no problem, and the day their count changed', j([fixes.callouts.to_date, 'limit' in fixes, verdict.problem, fixes.recounted]), '[0.3,false,null,"2026-11-28"]');
    const g = [{ name: 'fix_tries_ratio', scope: 'repo', est: 1.9, lo90: 1.3, hi90: 2.6, margin: 1.25, p_worse: 0.95 }];
    const b = S.verdictOf(view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers', { guardrails: g })]) } })));
    t('DS-1068 AC3 a breached guardrail is a problem too', j([b.problem?.kind, b.problem?.lever]), '["guardrail","wrappers"]');
    const AI = 'acme__ai-agents';
    const old = view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl(evals), [`${AI}/lever-evals.jsonl`]: jsonl([{ ...evalRow('memory', { on: 29, off: 29 }), repo: AI }]) } }));
    const ov = S.verdictOf(old);
    t('DS-1068 AC3 a repo not enrolled never leads the verdict', j([old.panels.board.levers.find((l) => l.lever === 'memory').cells.some((c) => c.repo === 'ai-agents' && c.state === 'trial'), ov.lead.lever, ov.testing]), '[true,"wrappers",2]');
  }

  // AC4: each lever's on and off counts per repo and its minimum; a repo not enrolled is listed once.
  {
    const v = view(machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers', { on: 25, off: 22 })]) } }));
    const s = S.leversSlice(v);
    t('DS-1068 AC4 the repos not enrolled are listed once', j(s.not_enrolled.map((r) => `${r.repo}:${r.row}`)), '["ai-agents:none","studia-web:missing","studia-zendesk:missing"]');
    t('DS-1068 AC4 and are not on any lever', s.levers.every((l) => l.cells.every((c) => c.repo === 'desk-skills')), true);
    const wr = s.levers.find((l) => l.lever === 'wrappers');
    t('DS-1068 AC4 a lever carries its minimum and each repo its on and off counts', j([wr.min, wr.cells[0].on, wr.cells[0].off, wr.cells[0].min]), '[30,25,22,30]');
    const one = S.leverSlice(v, 'wrappers');
    t('DS-1068 AC4 the lever page has the same counts and the repos not enrolled', j([one.cells[0].sample.on, one.cells[0].sample.off, one.not_enrolled.length, one.min]), '[25,22,3,30]');
    v.panels.board.levers.find((l) => l.lever === 'wrappers').cells.find((c) => c.repo === 'desk-skills').sample.on = null;
    const blank = S.leversSlice(v).levers.find((l) => l.lever === 'wrappers').cells[0];
    t('DS-1068 AC7 a count the evaluation did not record is null with a reason', j([blank.on, blank.reasons?.on, blank.reasons?.off]), '[null,"not recorded by the latest evaluation",null]');
    t('DS-1068 AC7 and on the lever page too', S.leverSlice(v, 'wrappers').cells[0].sample.reasons?.on, 'not recorded by the latest evaluation');
  }

  // A pair trial's change is in both its levers' histories.
  {
    const pair = { v: 1, id: 'p1', at: iso(DAY), repo: DS, kind: 'pair', pair: 'memory+wrappers', levers: ['wrappers', 'memory'], trial_id: 'x', from: 'trial', to: 'reverted', actor: 'controller', reason_code: 'audit_p0' };
    const v = view(machine({ repos: autoRepos, files: { [`${DS}/levers.jsonl`]: jsonl([pair]) } }));
    t('DS-1068 a pair change is on each of its levers', ['memory', 'wrappers', 'codex'].map((l) => S.leverSlice(v, l).changes.filter((e) => e.kind === 'pair').length).join(), '1,1,0');
  }

  // AC5 and AC7: daily, weekly and monthly points; before data starts, null with a reason, never 0.
  {
    const v = view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-1', 7), row('DS-2', 3)]) }));
    const m = S.trendsSlice(v).metrics.cost;
    t('DS-1068 AC5 30 days, 6 weeks, 12 months', `${m.daily.length} ${m.weekly.length} ${m.monthly.length}`, '30 6 12');
    t('DS-1068 AC5 a week before data starts is null with the reason', j(m.weekly[0]), '{"week":"2026-09-28","value":null,"reason":"no data before 8 Nov"}');
    t('DS-1068 AC5 a month before data starts too', j(m.monthly[0]), '{"month":"2025-12","value":null,"reason":"no data before 8 Nov"}');
    t('DS-1068 AC5 no point before data starts is 0', [...m.daily, ...m.weekly, ...m.monthly].filter((p) => p.value === 0).length, 0);
    t('DS-1068 AC7 a recorded day with no ticket says so', j(m.daily.at(-1)), '{"date":"2026-11-14","value":null,"reason":"no tickets merged"}');
    t('DS-1068 AC7 a null callout carries its reason', j([m.callouts.yesterday, m.reasons.yesterday, m.reasons.wow_pct]), '[null,"no tickets merged","no data before 8 Nov"]');
    t('DS-1068 AC7 no data at all', S.trendsSlice(view(machine())).metrics.cost.weekly[0].reason, 'no data yet');
    const side = (median_usd) => ({ accepted: 3, costed: median_usd == null ? 0 : 3, median_usd, audited: 0, p0: null, p1: null, p2: null });
    const e = { kind: 'pr', at: iso(DAY), pr: 7, ticket: 'DS-7', title: 'x', sha: 'abc', paths: ['skills/a.md'], before: side(null), after: side(12.5) };
    const o = S.overviewSlice(view(machine(), { changeLogs: logs([e]) })).change_log.entries[0];
    t('DS-1068 AC7 a change with no cost recorded before it is null with a reason', j([o.before.median_usd, o.before.reasons?.median_usd, o.after.reasons?.median_usd ?? null]), '[null,"no merged ticket with its cost recorded",null]');
    t('DS-1068 AC7 and with no PR audited, its findings too', j([o.before.p0, o.before.reasons?.p0]), '[null,"no PR of these tickets audited"]');
    const zero = S.trendsSlice(view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-1', 3, { cost: 0 }), row('DS-2', 3, { cost: 10 }), row('DS-3', 5, { cost: 0 })]) }))).metrics.cost;
    const at = (d) => zero.daily.find((p) => p.date === d);
    t('DS-1068 AC7 a merged ticket costing $0 is not averaged in as $0', at('2026-11-12').value, 10);
    t('DS-1068 AC7 a day whose tickets recorded no cost says so', j(at('2026-11-10')), '{"date":"2026-11-10","value":null,"reason":"tickets merged, none with this figure recorded"}');
    t('DS-1068 AC7 a change carries its file count, not its paths', j([o.files, 'paths' in o]), '[1,false]');
    const out = S.trendsSlice(view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-1', 5), row('DS-2', 3, { cost: 0, complete: false })]) }))).metrics.cost;
    t('DS-1068 AC7 a day whose merged tickets were all left out says so, not that none merged', j(out.daily.find((p) => p.date === '2026-11-12')), '{"date":"2026-11-12","value":null,"reason":"tickets merged, every one left out of the figures"}');
  }

  // Size: a machine as busy as the live one (four repos, 344 changes, a month of tickets, every lever
  // evaluated and changing) writes slices under 300 KB together.
  {
    const evals = Object.keys(REGISTRY).map((l) => evalRow(l, { guardrails: [{ name: 'fix_tries_ratio', scope: 'repo', est: 1.1, lo90: 0.9, hi90: 1.3, margin: 1.25, p_worse: 0.3 }] }));
    const levers = Object.keys(REGISTRY);
    const log = Array.from({ length: 120 }, (_, i) => tr(iso((i % 40) * DAY + i * MIN), levers[i % levers.length], { kind: i % 3 ? 'transition' : 'evidence_incomplete' }));
    const rows = Array.from({ length: 300 }, (_, i) => row(`DS-${i + 1}`, (i % 30) + 1, { fix: i % 4 ? 0 : 1 }));
    const changes = Array.from({ length: 344 }, (_, i) => ({
      kind: i % 10 ? 'pr' : 'claude', at: iso((i % 30) * DAY + i * MIN), pr: i, ticket: `DS-${i}`, title: `A change to how workers run, number ${i}`, sha: `${i}`.padStart(40, 'a'),
      paths: ['skills/desk-ticket/SKILL.md', 'desk/bin/briefing.mjs'], from: '2.4.0', to: `2.4.${i}`,
      before: { accepted: 9, costed: 9, median_usd: 15.2, audited: 3, p0: 0, p1: 0.3, p2: 1 }, after: { accepted: 9, costed: 9, median_usd: 14.2, audited: 3, p0: 0, p1: 0.3, p2: 1 },
    }));
    const m = machine({ repos: autoRepos, files: { [`${DS}/lever-evals.jsonl`]: jsonl(evals), [`${DS}/levers.jsonl`]: jsonl(log), ...evidence(DS, rows) } });
    const { files } = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out: m.out, changeLogs: logs(changes), shippedInputs: m.shippedInputs });
    const slices = files.slices.reduce((n, f) => n + statSync(f).size, 0);
    t(`DS-1068 the slices are under 300 KB together (${Math.round(slices / 1024)} KB)`, slices < 300 * 1024, true);
    t('DS-1068 and far smaller than view.json', slices < statSync(files.view).size, true);
  }
}

// DS-1070: time per ticket, the median hours from first start to merge, beside cost and tokens.
{
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const renderPage = (view) => renderPages(view)['index.html'];
  const at = (h) => iso(9 * DAY - h * HOUR);
  const rows = [
    // 4 hours from the first of two starts, and 6 hours.
    row('DS-1', 9, { merged: at(5), start_records: [{ at: at(1) }, { at: at(3) }] }),
    row('DS-2', 9, { merged: at(6), start_records: [{ at: at(0) }] }),
    row('DS-3', 9, { start_records: [{ claude_version: '2.4.1' }] }),
    row('DS-4', 9, { merged: null }),
    // A first start after its merge is no time, never a negative one.
    row('DS-6', 9, { merged: at(6), start_records: [{ at: at(7) }] }),
  ];
  const timed = BASELINE.replace('  repair cycles', '  time per accepted ticket: median 8.00 hours from first start to merge, over 20 of 24; 4 left out, with no recorded start or requeued after merging\n  repair cycles');
  const evals = { [`${DS}/lever-evals.jsonl`]: jsonl([{ ...evalRow('wrappers', { on: 31, off: 31 }), time: { ratio: 0.9, lo90: 0.82, hi90: 1.01, margin: 1.05, hours: { on: 5.4, off: 6 }, n: { on: 31, off: 33, excluded: { no_start: 2 } }, scope: 'pooled' } }]) };
  const v = view(machine({ repos: autoRepos, files: { ...evidence(DS, rows), ...evals, [`${DS}/phase0-baseline-2026-11-13.txt`]: timed } }));
  const m = v.panels.trends.metrics.time;
  t('DS-1070 AC1 time is the median hours from first start to merge, per accepted ticket', `${m.callouts.to_date} ${m.unit} ${m.baseline.basis}`, '5 hours, first start to merge (median) per accepted ticket');
  t('DS-1070 AC1 keyed by the day each ticket merged', `${m.keyed_by} ${m.counts.to_date}`, 'merged_at 2');
  t('DS-1070 AC2 a merged ticket with no start before its merge is left out and counted, never 0 hours', j(m.excluded), '{"total":2,"of":4,"by_reason":{"no_start":2}}');
  t('DS-1070 AC3 the baseline carries the before-levers median time', `${v.baseline.time_hours} ${m.baseline.value} ${m.baseline.why}`, '8 8 null');
  t('DS-1070 AC4 time has 30 daily, 6 weekly and 12 monthly points', `${m.daily.length} ${m.weekly.length} ${m.monthly.length}`, '30 6 12');
  t('DS-1070 AC4 last week\'s point', m.callouts.last_week, 5);
  const c = cell(v, 'wrappers').time;
  t('DS-1070 AC5 a lever\'s evidence carries median time on each side', `${c.hours.on} ${c.hours.off} ${c.label} ${c.n}`, '5.4 6 no slower than off 31');
  t('DS-1070 AC5 below the minimum sample, as cost', `${V.timeView({ ratio: 1.2, lo90: 1.1, hi90: 1.3, n: { on: 12, off: 40 } }, 30).label}`, 'too early: 12 of 30');
  t('DS-1070 AC5 a time interval over the margin can\'t rule out slower', V.timeView({ lo90: 0.98, hi90: 1.12, n: { on: 31, off: 31 } }, 30).verdict, 'cant_rule_out_slower');
  t('DS-2060 AC2 an estimate on the balanced test is worded by its chance of being slower', [0.4, 0.9, null].map((p_slower) => V.timeView({ lo90: 0.98, hi90: 1.4, margin: 1.25, test: 'balanced', p_slower, n: { on: 31, off: 31 } }, 30).label).join(' | '),
    'not shown to be over 25% slower | likely over 25% slower | no interval recorded');
  const page = renderPage(v);
  t('DS-2034 AC5 time grouped by merge day is never set against before levers in the headline', /<h2 id="vh">[^<]*(faster|slower|Last week)/.test(page), false);
  t('DS-1070 AC8 How desk decides says kept only if cheaper and past the time test', page.includes('desk keeps the lever only if those tickets cost less and pass the repo’s Lever time test, and nothing else got worse'), true);
  const old = view(machine({ repos: autoRepos, files: evidence(DS, rows) })).panels.trends.metrics.time.baseline;
  t('DS-1070 AC3 a baseline with no start times is null with its reason', `${old.value} ${old.why}`, 'null this baseline report has no time per accepted ticket line: it predates start times being reported');
}

// The Changes page's slices, view/changes-<n>.json, 7 days a page, only changes with an effect, in plain
// words.
{
  const { existsSync, readdirSync } = await import('node:fs');
  const side = (o = {}) => ({ accepted: 0, costed: 0, median_usd: null, audited: 0, p0: null, p1: null, p2: null, ...o });
  const pr = (at, o = {}) => ({ kind: 'pr', at, pr: o.pr ?? 1687, ticket: o.ticket ?? null, title: o.title ?? 'fix(needs-you): #1687 a change', summary: o.summary ?? null,
    sha: 'ab'.repeat(20), paths: o.paths ?? ['skills/desk-pr/SKILL.md'], before: side(o.before), after: side(o.after) });
  const cfg = (at, row, from, to) => ({ kind: 'config', at, row, from, to, file: '/Users/pat/.config/desk/config.md', was_file: '/Users/pat/.config/desk/config.md.bak', was_at: at, before: side(), after: side() });
  const entries = [
    pr(iso(1 * HOUR), { ticket: 'DS-1687', summary: 'needs-you: checks after a merge are counted apart from what needs you', title: 'fix(needs-you): #1687 DS-1687 count post-merge checks apart' }),
    pr(iso(2 * HOUR), { pr: 1688, ticket: 'DS-1688', title: 'fix(desk-q): #1688 DS-1688 headless sessions fold into one line', before: side({ accepted: 4, costed: 4, median_usd: 16.2 }) }),
    pr(iso(9 * DAY), { pr: 1500, title: 'feat: a skill change', before: side({ accepted: 3, costed: 0 }), after: side({ accepted: 2, costed: 2, median_usd: 9, audited: 1, p0: 0, p1: 1, p2: 0 }) }),
    cfg(iso(3 * HOUR + 20_000), '§3b Preferred dev-server port', ['3200'], ['3201']),
    cfg(iso(3 * HOUR + 10_000), '§3b Preferred dev-server port', ['3201'], ['3202']),
    cfg(iso(4 * HOUR), '§4 Priority', ['customfield_10300', 'P0'], ['customfield_10301', 'P0']),
    cfg(iso(5 * HOUR), '§4 Test sign-in', ['e2e@example.test'], ['qa-user@example.test']),
    cfg(iso(6 * HOUR), '§4 Unit tests', null, ['none']),
    cfg(iso(7 * HOUR), '§4 Unit tests', ['pnpm test'], ['pnpm vitest run']),
    cfg(iso(8 * HOUR), '§2 Handoff directory', ['~/desk-handoff/'], ['/Users/pat/handoff/']),
    cfg(iso(8 * HOUR + 90_000), '§4 Command prefix', ['none'], ['mise exec --']),
    cfg(iso(8 * HOUR + 200_000), '§2 Primary repo root', ['/srv'], ['/opt']),
    cfg(iso(8 * HOUR + 300_000), '§4 **check builds**', ['none'], ['Flows image: ./scripts/ensure-flows-image.sh']),
    cfg(iso(8 * HOUR + 400_000), '§4 Acceptance specs', ['none'], ['tests/acceptance/', 'pnpm vitest run tests/acceptance -t "{ids}"']),
    cfg(iso(9 * HOUR), '§3b Preferred dev-server port', ['3202'], ['3203']),
    cfg(iso(9 * HOUR - 5_000), '§3b Preferred dev-server port', ['3203'], ['3202']),
    { kind: 'claude', at: iso(4 * DAY), from: '2.0.1 (Claude Code)', to: '2.0.2 (Claude Code)', ticket: 'DS-9', session: 's', before: side({ accepted: 5, costed: 5, median_usd: 12 }), after: side() },
  ];
  const log = { v: 1, window_days: 7, entries };
  const levers = jsonl([
    { kind: 'transition', lever: 'memory', from: 'trial', to: 'reverted', actor: 'levers-evaluate', reason_code: 'nope', reason: 'ask pat@example.com', at: iso(1 * DAY) },
    { kind: 'transition', lever: 'memory', from: 'trial', to: 'reverted', actor: 'levers-trips', reason_code: 'skipped_preflight_failure', reason: 'a worker was refused `pnpm --version`', at: iso(2.5 * DAY) },
    { kind: 'row_change', actor: 'ben', reason_code: 'row_change', reason: 'now reads `auto`', before: 'auto', after: 'auto', at: iso(2 * DAY) },
    // Two choices for one lever logged under one time are two changes.
    { kind: 'override', lever: 'memory', to: 'on', actor: 'ben', reason_code: 'ben_override', reason: 'set on by hand with levers decide', at: iso(1.5 * DAY) },
    { kind: 'override', lever: 'memory', to: 'off', actor: 'ben', reason_code: 'ben_override', reason: 'set off by hand with levers decide', at: iso(1.5 * DAY) },
  ]);
  // A freeze is written to every repo's lever log under one time.
  const freeze = jsonl([{ kind: 'freeze', repo: '*', actor: 'ben', reason_code: 'freeze', reason: 'frozen by hand', at: iso(3 * DAY) }]);
  const m = machine({ files: { [`${DS}/levers.jsonl`]: `${levers}${freeze}`, 'acme__ai-agents/levers.jsonl': freeze } });
  const out = join(m.out, 'slices');
  w(join(out, 'view', 'changes-9.json'), '{}\n');
  const changeLogs = (r) => (r.slug === DS ? { log, error: null } : { log: null, error: null });
  const { files } = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out, changeLogs });
  const pages = files.changes.map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const [p1, p2] = pages;
  const e1 = p1.days.flatMap((d) => d.entries);
  const e2 = p2.days.flatMap((d) => d.entries);
  t('AC1 the slices are written beside the view as view/changes-<n>.json', j(readdirSync(join(out, 'view')).filter((f) => f.startsWith('changes-')).sort()), '["changes-1.json","changes-2.json"]');
  t('AC1 a page an earlier build left beyond the last is removed', existsSync(join(out, 'view', 'changes-9.json')), false);
  t('AC1 7 calendar days a page, page 1 ending today', j([p1.from_day, p1.to_day, p2.from_day, p2.to_day, p1.window_days, p1.pages]), '["2026-11-09","2026-11-15","2026-11-02","2026-11-08",7,2]');
  t('AC1 newest first, by day and within it', j([p1.days.map((d) => d.day), e1.every((e, i, a) => !i || Date.parse(a[i - 1].at) >= Date.parse(e.at))]), j([['2026-11-15', '2026-11-14', '2026-11-13', '2026-11-12', '2026-11-11'], true]));
  t('AC1 an older change is on the page holding its day', j(e2.map((e) => e.pr)), '[1500]');
  const settings = e1.filter((e) => e.kind === 'settings');
  t('AC1 a row that reads none on both sides is left out', settings.some((e) => e.rows.some((r) => r.row === 'Unit tests' && r.now?.length === 0)), false);
  t('AC1 edits in one minute that end where they began are left out', settings.filter((e) => e.rows.some((r) => r.row === 'Preferred dev-server port')).length, 1);
  t('AC1 a levers row change that changed nothing is left out', e1.some((e) => e.change === 'row_change'), false);
  t('AC1 the counts by kind, the page\'s, every page\'s and the day\'s', j([p1.counts, p1.totals.all, p1.days[0].counts.all]), j([{ all: 17, lever: 5, pr: 2, settings: 9, claude: 1 }, 18, 11]));
  t('AC1 two choices for one lever under one time are both kept', e1.filter((e) => e.change === 'override').length, 2);
  t('AC4 a trip whose reason holds a command reads as its reason code\'s wording', e1.find((e) => e.change === 'transition' && e.at === iso(2.5 * DAY).replace(/\.\d{3}Z$/, 'Z'))?.note, 'a worker that skipped its preflight failed on something the preflight checks');
  t('AC4 a lever set by hand keeps the reason naming the value, as the Levers page shows it', j(e1.filter((e) => e.change === 'override').map((e) => e.note).sort()), j(['set off by hand with levers decide', 'set on by hand with levers decide']));
  t('AC1 a freeze in every repo\'s lever log is one entry', j(e1.filter((e) => e.change === 'freeze').map((e) => [e.title, e.repo])), j([['Trials frozen in every repo', 'every repo']]));
  const port = settings.find((e) => e.rows[0].row === 'Preferred dev-server port');
  t('AC2 several edits to one row in a minute are one entry naming the row and the count', j([port.title, port.rows.length, port.rows[0].edits, port.rows[0].was, port.rows[0].now]), j(['Preferred dev-server port changed', 1, 2, ['3200'], ['3202']]));
  const prs = e1.filter((e) => e.kind === 'pr');
  t('AC3 a PR naming a ticket is titled by its summary, in plain words', prs[0].title, 'Checks after a merge are counted apart from what needs you');
  t('AC3 otherwise its title without the type, scope, PR number or key', j([prs[1].title, prs[1].ticket, prs[1].pr]), j(['Headless sessions fold into one line', 'DS-1688', 1688]));
  t('AC3 a squash title is sentence case too', e2[0].title, 'A skill change');
  t('AC3 no title reads as a conventional-commit subject', [...e1, ...e2].some((e) => /^[a-z]+(\(|:)|#\d/.test(e.title)), false);
  const valueOf = (row) => settings.flatMap((e) => e.rows).find((r) => r.row === row);
  t('AC4 a sign-in email reads as the sign-in account', j([valueOf('Test sign-in').was, valueOf('Test sign-in').now, valueOf('Test sign-in').redacted]), j([['the sign-in account'], ['the sign-in account'], ['email']]));
  t('AC4 a Jira field id reads as a Jira field', j(valueOf('Priority').now), j(['a Jira field', 'P0']));
  t('AC4 a command reads as a command', j([valueOf('Unit tests').was, valueOf('Unit tests').redacted]), j([['a command'], ['command']]));
  t('AC4 an absolute path reads as a file path', j(valueOf('Handoff directory').now), j(['a file path']));
  t('AC4 a command in a text row reads as a command', j(valueOf('Command prefix').now), j(['a command']));
  t('AC4 a named check\'s command is hidden, its name kept, under a label written with emphasis', j(valueOf('Check builds').now), j(['Flows image: a command']));
  t('AC4 the acceptance specs command is hidden, its directory kept', j(valueOf('Acceptance specs').now), j(['tests/acceptance/', 'a command']));
  t('AC4 a one-segment path reads as a file path', j([valueOf('Primary repo root').was, valueOf('Primary repo root').now]), j([['a file path'], ['a file path']]));
  const turnedOff = e1.find((e) => e.change === 'transition');
  t('AC4 a lever change is worded as the Levers page words it, its reason scrubbed', j([turnedOff.title.startsWith('Turned off memory'), turnedOff.note]), j([true, 'ask an email address']));
  const bytes = files.changes.map((f) => readFileSync(f, 'utf8')).join('');
  t('AC4 no slice holds an email address or a Jira field id', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}|customfield_/i.test(bytes), false);
  t('AC4 nor an absolute path', /\/Users\//.test(bytes), false);
  t('AC5 a figure desk lacks is null with its reason', j([e2[0].before.median_usd, e2[0].before.why.median_usd, e2[0].before.p0, e2[0].before.why.p0]), j([null, 'no merged ticket had its cost recorded', null, 'no merged PR was audited']));
  t('AC5 a side with every figure has no reasons, and a final after side no final_on', j([e2[0].after.median_usd, e2[0].after.p0, e2[0].after.why ?? null, e2[0].after.final_on ?? null]), '[9,0,null,null]');
  const claude = e1.find((e) => e.kind === 'claude');
  t('AC5 an after side still filling in says so, and when it is final', j([claude.title, claude.after.median_usd, claude.after.why.median_usd, claude.after.final_on]), j(['Claude Code 2.0.1 to 2.0.2', null, 'no ticket has finished since', iso(-3 * DAY).replace(/\.\d{3}Z$/, 'Z')]));
  t('AC5 a settings change has no figures, and says why', j([port.before, port.why.figures]), j([null, 'a settings change has no before-and-after']));
  const L = await import('../desk/bin/desk-changes.mjs');
  const zero = L.sideOf({ tickets: [{ key: 'Z', merged_at: iso(HOUR), cost: 0, cost_complete: true }], audits: [], from: NOW - DAY, to: NOW });
  t('AC5 a merged ticket with no cost record is not a $0 figure', j([zero.median_usd, zero.costed, zero.accepted]), '[null,0,1]');

  // The routine refresh writes the slices too, from the view it writes.
  const R = await import('../desk/bin/levers-refresh.mjs');
  const dir = join(m.out, 'refresh');
  const r = R.refresh({ root: m.root, configRoot: m.configRoot, dir });
  const live = JSON.parse(readFileSync(join(dir, 'view.json'), 'utf8'));
  const first = existsSync(join(dir, 'view', 'changes-1.json')) ? JSON.parse(readFileSync(join(dir, 'view', 'changes-1.json'), 'utf8')) : null;
  t('AC1 a refresh writes the slices beside the view.json it writes', j([r.ok, first?.page, first?.generated_at === live.generated_at]), j([true, 1, true]));
}

// A live-sized change log fits in 300 KB of slices: 1,253 changes in 30 days, the PRs at 176 in 7 days,
// the settings rows in bursts of ten a minute, 143 of them rows that changed nothing.
{
  const side = (n) => ({ accepted: n, costed: n, median_usd: 15.37, audited: 3, p0: 0, p1: 0.33, p2: 1.67 });
  const entries = [];
  for (let i = 0; i < 760; i++) {
    entries.push({ kind: 'pr', at: iso(i * 56 * MIN), pr: 700 + i, ticket: `DS-${700 + i}`, title: `fix(levers-view): #${700 + i} DS-${700 + i} the change log slices hold seven days a page, in plain words`,
      summary: null, sha: 'cd'.repeat(20), paths: Array.from({ length: 6 }, (_, k) => `desk/bin/worker-file-${k}.mjs`), before: side(180), after: side(i < 120 ? 20 : 170) });
  }
  for (let i = 0; i < 340; i++) entries.push({ kind: 'config', at: iso(Math.floor(i / 10) * 20 * HOUR + i * 1000), row: `§3b Row ${i % 40}`, from: [`${i}`], to: [`${i + 1}`], before: side(180), after: side(170) });
  for (let i = 0; i < 143; i++) entries.push({ kind: 'config', at: iso(i * 5 * HOUR), row: `§4 Row ${i}`, from: null, to: ['none'], before: side(180), after: side(170) });
  for (let i = 0; i < 10; i++) entries.push({ kind: 'claude', at: iso(i * 3 * DAY + HOUR), from: `2.0.${i}`, to: `2.0.${i + 1}`, ticket: 'DS-1', session: 's', before: side(180), after: side(170) });
  const m = machine();
  const out = join(m.out, 'size');
  const changeLogs = (r) => (r.slug === DS ? { log: { v: 1, window_days: 7, entries }, error: null } : { log: null, error: null });
  const { files } = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out, changeLogs });
  const kb = files.changes.reduce((n, f) => n + readFileSync(f).length, 0) / 1024;
  t(`Verification the slices for a live-sized log are under 300 KB together (${Math.round(kb)} KB)`, kb < 300, true);
}

// DS-1069 AC1: a busy week is split across pages of at most PAGE_BYTES of rendered changes, newest
// first, each page under 300 KB, and an older week keeps a page of its own after them. Two weeks: one of
// 420 PRs, and one of 121 PRs with 30 settings edits of six long list rows each.
{
  const P = await import('../desk/bin/levers-page.mjs');
  const { PAGE_BYTES } = await import('../desk/bin/changes-slices.mjs');
  const side = (n) => ({ accepted: n, costed: n, median_usd: 15.37, audited: 3, p0: 0, p1: 0.33, p2: 1.67 });
  const pr = (i, at) => ({ kind: 'pr', at, pr: 2000 + i, ticket: `DS-${2000 + i}`, title: `fix(levers-view): #${2000 + i} DS-${2000 + i} a busy week's change with a long title that fills its row in plain words`,
    summary: null, sha: 'ef'.repeat(20), paths: Array.from({ length: 6 }, (_, k) => `desk/bin/worker-file-${k}.mjs`), before: side(180), after: side(170) });
  const older = { kind: 'pr', at: iso(9 * DAY), pr: 1999, ticket: 'DS-1999', title: 'fix: an older week', summary: null, sha: 'ab'.repeat(20), paths: [], before: side(1), after: side(1) };
  const list = (n, tag) => Array.from({ length: 20 }, (_, k) => `${tag}-value-${n}-${k}-with-a-long-name`);
  const weeks = {
    prs: Array.from({ length: 420 }, (_, i) => pr(i, iso(i * 20 * MIN))),
    // Scrubbing turns each /a/b into "a file path", more than doubling a title still under the 300
    // characters a page shows, so a change measured before it was scrubbed would overfill its page.
    paths: Array.from({ length: 420 }, (_, i) => ({ ...pr(i, iso(i * 20 * MIN)), summary: `/a/b ${i} ${'/a/b '.repeat(19)}` })),
    settings: [
      ...Array.from({ length: 121 }, (_, i) => pr(i, iso(i * 60 * MIN))),
      ...Array.from({ length: 30 }, (_, g) => Array.from({ length: 6 }, (_, r) => ({ kind: 'config', at: iso(g * 4 * HOUR + 30 * MIN + r * 1000), row: `§3b Long list row ${r}`, from: list(g, 'old'), to: list(g, 'new'), before: side(180), after: side(170) }))).flat(),
    ],
  };
  for (const [name, week] of Object.entries(weeks)) {
    const m = machine();
    const out = join(m.out, `busy-${name}`);
    const changeLogs = (r) => (r.slug === DS ? { log: { v: 1, window_days: 7, entries: [...week, older] }, error: null } : { log: null, error: null });
    const { view, files } = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out, changeLogs });
    const pages = files.changes.map((f) => JSON.parse(readFileSync(f, 'utf8')));
    const n = pages.length - 1;
    const ids = (p) => p.days.flatMap((d) => d.entries.map((e) => e.id));
    t(`DS-1069 AC1 ${name}: a busy week takes several pages, then the older week its own`, j([n > 1, pages.map((p) => [p.page, p.pages, p.week, p.part, p.parts])]),
      j([true, [...Array.from({ length: n }, (_, i) => [i + 1, n + 1, 1, i + 1, n]), [n + 1, n + 1, 2, 1, 1]]]));
    const all = pages.slice(0, n).flatMap(ids);
    const at = new Map(pages.flatMap((p) => p.days.flatMap((d) => d.entries)).map((e) => [e.id, Date.parse(e.at)]));
    t(`DS-1069 AC1 ${name}: the split pages run newest first with every change once`, j([new Set(all).size, all.length, pages.slice(0, n).reduce((k, p) => k + p.counts.all, 0), all.every((id, i) => !i || at.get(all[i - 1]) >= at.get(id))]), j([all.length, all.length, all.length, true]));
    t(`DS-1069 AC1 ${name}: each split page holds at most PAGE_BYTES of changes`, pages.every((p) => p.days.flatMap((d) => d.entries).reduce((b, e) => b + P.changeBytes(e, 'UTC', NOW), 0) <= PAGE_BYTES), true);
    t(`DS-1069 AC1 ${name}: each split page names its week`, j(pages.map((p) => [p.from_day, p.to_day])), j([...Array(n).fill(['2026-11-09', '2026-11-15']), ['2026-11-02', '2026-11-08']]));
    // The pages are aged from the view's build time, so the view is built as of the fixture's clock.
    const html = P.renderPages({ ...view, generated_at: new Date(NOW).toISOString() });
    const files_ = Object.keys(html).filter((f) => f.startsWith('changes'));
    t(`DS-1069 AC1 ${name}: the pages hold the slices' split`, files_.length, n + 1);
    const big = files_.map((f) => [f, Math.round(Buffer.byteLength(html[f]) / 1024)]);
    t(`DS-1069 AC1 ${name}: every Changes page of a busy week is under 300 KB (${j(big)})`, j(big.filter(([, kb]) => kb >= 300)), '[]');
    t(`DS-1069 AC1 ${name}: a split page says which part of its week it is`, html['changes-2.html'].includes(`part 2 of ${n}`) && !html[`changes-${n + 1}.html`].includes(' part '), true);
    t(`DS-1069 AC1 ${name}: only the first part of this week labels today`, [html['changes.html'].includes('Today, '), html['changes-2.html'].includes('Today, ')].join(), 'true,false');
  }
  // One save that rewrites 45 rows, each a list of 340 values, is one change: the page shows 30 rows and
  // 300 characters of each side, and says how many more, so it stays under 300 KB on its own.
  const save = Array.from({ length: 45 }, (_, r) => ({ kind: 'config', at: iso(2 * HOUR + 30_000 + r * 100), row: `§3b Long list row ${r}`, from: Array.from({ length: 340 }, (_, k) => `old-${r}-${k}`), to: Array.from({ length: 340 }, (_, k) => `new-${r}-${k}-"quoted"&<tag>`) }));
  const m = machine();
  const changeLogs = (r) => (r.slug === DS ? { log: { v: 1, window_days: 7, entries: save }, error: null } : { log: null, error: null });
  const { view } = V.build({ root: m.root, configRoot: m.configRoot, now: NOW, tz: 'UTC', out: join(m.out, 'one-save'), changeLogs });
  const page = P.renderPages({ ...view, generated_at: new Date(NOW).toISOString() })['changes.html'];
  const kb = Math.round(Buffer.byteLength(page) / 1024);
  t(`DS-1069 AC1 one save of 45 long list rows is one page under 300 KB (${kb} KB)`, kb < 300, true);
  const rows = /<ul class="srows">(.*?)<\/ul>/s.exec(page)?.[1] ?? '';
  t('DS-1069 AC1 it shows 30 rows and says how many more', [(rows.match(/<li>/g) ?? []).length, rows.endsWith('<li class="muted">and 15 more rows</li>')].join(), '30,true');
  // A save of 30 rows whose labels and values are all characters HTML escapes would still pass 120 KB as
  // one change, so it shows only its summary line.
  {
    const amp = Array.from({ length: 30 }, (_, r) => ({ kind: 'config', at: iso(3 * HOUR + 30_000 + r * 100), row: `§3b ${'&'.repeat(400)} ${r}`, from: ['&'.repeat(400)], to: ['<'.repeat(400)] }));
    const m3 = machine();
    const logs = (r) => (r.slug === DS ? { log: { v: 1, window_days: 7, entries: amp }, error: null } : { log: null, error: null });
    const { view: v3 } = V.build({ root: m3.root, configRoot: m3.configRoot, now: NOW, tz: 'UTC', out: join(m3.out, 'amp'), changeLogs: logs });
    const h3 = P.renderPages({ ...v3, generated_at: new Date(NOW).toISOString() })['changes.html'];
    const kb3 = Math.round(Buffer.byteLength(h3) / 1024);
    t(`DS-1069 AC1 a change over 120 KB shows its summary line and says why (${kb3} KB)`, [kb3 < 60, h3.includes('30 settings changed at once'), h3.includes('Too long to show here: desk-changes lists it in full.'), h3.includes('class="srows"')].join(), 'true,true,true,false');
  }
  // A lever with 60 changes whose reasons are long and all quotes, and five quote-heavy commits a day for
  // five days: its page shows the newest 50 and how many more, and Trends keeps its marker words short.
  {
    const q = '"'.repeat(400);
    const lev = jsonl(Array.from({ length: 60 }, (_, i) => ({ kind: 'override', lever: 'memory', to: i % 2 ? 'on' : 'off', actor: 'ben', reason_code: 'not-a-known-code', reason: `${i} ${q}`, at: iso(i * 7 * HOUR + 5 * MIN) })));
    const commits = Array.from({ length: 25 }, (_, i) => ({ kind: 'pr', at: iso(Math.floor(i / 5) * DAY + (i % 5) * HOUR + 10 * MIN), pr: null, sha: `${i}`.padStart(40, 'a'), title: `Commit ${i} ${q}`, summary: null, paths: [] }));
    const m4 = machine({ files: { [`${DS}/levers.jsonl`]: lev } });
    const logs = (r) => (r.slug === DS ? { log: { v: 1, window_days: 7, entries: commits }, error: null } : { log: null, error: null });
    const { view: v4 } = V.build({ root: m4.root, configRoot: m4.configRoot, now: NOW, tz: 'UTC', out: join(m4.out, 'quotes'), changeLogs: logs });
    const h4 = P.renderPages({ ...v4, generated_at: new Date(NOW).toISOString() });
    const sizes = Object.entries(h4).map(([f, h]) => [f, Math.round(Buffer.byteLength(h) / 1024)]);
    t(`DS-1069 AC1 long lever reasons and quote-heavy commits leave every page under 300 KB (${j(sizes.filter(([, kb]) => kb > 50))})`, sizes.every(([, kb]) => kb < 300), true);
    t('DS-1069 AC1 a lever page shows its newest 50 changes and how many more', (h4['lever-memory.html'] ?? '').includes('and 10 earlier changes, on Changes'), true);
  }
  // A commit with no PR is titled by its whole subject: the pages show its first 300 characters.
  {
    const m2 = machine();
    const huge = { kind: 'pr', at: iso(HOUR), pr: null, sha: 'cd'.repeat(20), title: `Huge ${'& '.repeat(30_000)}`, summary: null, paths: [] };
    const logs = (r) => (r.slug === DS ? { log: { v: 1, window_days: 7, entries: [huge] }, error: null } : { log: null, error: null });
    const { view: v2 } = V.build({ root: m2.root, configRoot: m2.configRoot, now: NOW, tz: 'UTC', out: join(m2.out, 'huge'), changeLogs: logs });
    const h2 = P.renderPages({ ...v2, generated_at: new Date(NOW).toISOString() });
    const sizes = Object.entries(h2).map(([f, h]) => [f, Math.round(Buffer.byteLength(h) / 1024)]);
    t(`DS-1069 AC1 a 60 KB commit subject leaves every page under 300 KB (${j(sizes.filter(([, kb]) => kb > 50))})`, sizes.every(([, kb]) => kb < 300), true);
    t('DS-1069 AC1 its title is cut to 300 characters', h2['changes.html'].includes(`<span class="t">Huge ${'&amp; '.repeat(147)}&amp;…</span>`), true);
  }
  t('DS-1069 AC1 each side shows the values that fit and how many more', /<li>Long list row 44: old-44-0, old-44-1, [^<]*? <span class="muted">and \d+ more<\/span> to new-44-0-&quot;quoted&quot;&amp;&lt;tag&gt;, [^<]*? <span class="muted">and \d+ more<\/span><\/li>/.test(rows), true);
}

{
  // The change log reaches back to the first daily point's local midnight, in any zone and across a clock change.
  const sinceOf = (now, tz) => now - V.changeLogDays(now, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now))) * DAY;
  const late = Date.parse('2026-11-24T23:30:00Z');
  t('DS-1068 AC2 a change at 00:15 on the first daily point, the day the clocks went back, is read', sinceOf(late, 'Europe/London') <= Date.parse('2026-10-24T23:15:00Z'), true);
  t('DS-1068 AC2 the first daily point starting at UTC+14 is read whole', sinceOf(Date.parse('2026-11-24T09:30:00Z'), 'Pacific/Kiritimati') <= Date.parse('2026-10-24T10:00:00Z'), true);
  t('DS-1068 AC2 the read starts no more than a day before the first daily point', sinceOf(late, 'Europe/London') >= Date.parse('2026-10-24T00:00:00Z'), true);
}

// DS-1445 AC8: the week's cloud sessions and the share whose usage capture is missing.
{
  const { recordEnded } = await import('../desk/bin/cloud-worker.mjs');
  const root = scratch('levers-view-cloud-');
  const now = Date.parse('2026-12-09T12:00:00Z');
  const day = 86_400_000;
  const unread = { input: null, output: null, cache_read: null, cache_write: null, model: null, why: 'x' };
  const read = { input: 1, output: 2, cache_read: 3, cache_write: 4, model: 'm', why: null };
  const rec = (session, daysAgo, usage, extra = {}) => ({ key: session.toUpperCase(), session, branch: `b-${session}`, at: new Date(now - daysAgo * day).toISOString(), via: 'archive', usage, ...extra });
  mkdirSync(join(root, 'acme__a'), { recursive: true });
  mkdirSync(join(root, 'acme__b'), { recursive: true });
  recordEnded(join(root, 'acme__a'), [rec('s1', 1, read), rec('s2', 2, unread), rec('s3', 10, unread), rec('s4', 1, unread, { via: 'abandoned', writer: {} })], now);
  recordEnded(join(root, 'acme__b'), [rec('s5', 3, read), rec('s6', 6, unread)], now);
  const got = V.cloudCapture([{ slug: 'acme__a' }, { slug: 'acme__b' }, { slug: 'acme__none' }], root, now - 7 * day, now);
  t('DS-1445 AC8 the week\'s cloud sessions across repos, the missing ones and their share', JSON.stringify(got), JSON.stringify({ sessions: 4, missing: 2, missing_share: 0.5 }));
  t('DS-1445 AC8 a week with no cloud session has no share', JSON.stringify(V.cloudCapture([{ slug: 'acme__none' }], root, now - 7 * day, now)), JSON.stringify({ sessions: 0, missing: 0, missing_share: null }));
}
{
  // The hold-hours panel: the shipped tickets' usage holds by cause, read from the repo's stuck intervals,
  // and the Trends slice carries it for this computer only.
  const S = await import('../desk/bin/levers-slices.mjs');
  const interval = (key, cause, from, to) => JSON.stringify({ key, batch: null, cause, start: iso(from * HOUR), end: iso(to * HOUR), recorded: iso(to * HOUR) });
  const m = machine({ files: { [`${DS}/stuck-intervals.jsonl`]: `${[interval('DS-1', 'usage: pacing', 50, 47), interval('DS-1', 'usage: model', 47, 46), interval('DS-2', 'usage: login', 30, 29)].join('\n')}\n` } });
  const tickets = (slug) => (slug === DS ? [{ key: 'DS-1', added_at: iso(60 * HOUR), merged_at: iso(10 * HOUR) }, { key: 'DS-2', added_at: iso(40 * HOUR) }] : []);
  const v = view(m, { holdInputs: { tickets, lines: [] } });
  const h = v.panels.hold_hours;
  const cause = (c) => h.causes.find((x) => x.cause === c);
  t('DS-1447 AC1 the panel reads the shipped tickets only', j([h.state, h.shipped]), j(['ok', 1]));
  t('DS-1447 AC1 pacing and a model-scoped limit, each its hours', j([cause('usage: pacing').hours, cause('usage: model').hours]), j([3, 1]));
  t('DS-1447 AC4 a cause with no holds draws no data, not 0', j([cause('usage: login').hours, cause('usage: login').reason]), j([null, 'no shipped ticket held by it in the window']));
  t('DS-1447 the Trends slice carries it', S.trendsSlice(v).hold_hours?.shipped, 1);
  const empty = view(machine(), { holdInputs: { tickets: () => [], lines: [] } }).panels.hold_hours;
  t('DS-1447 AC4 nothing shipped: the panel is empty, each cause no data', j([empty.state, empty.causes.every((c) => c.hours == null)]), j(['empty', true]));
}

{
  // The idle-with-work panel, on made-up logs in the shape of the 6 to 20 December 2026 review: 702
  // half-hour slots, voicepa's with 19 no pass ran in and 401 at 0 workers, pr-ninja's with 18 and 424.
  const S = await import('../desk/bin/levers-slices.mjs');
  const SLOT = 30 * MIN, FROM = Date.parse('2026-12-06T00:00:00.000Z'), TO = Date.parse('2026-12-20T15:00:00.000Z');
  const time = (ms) => new Date(ms).toISOString();
  const pass = (ms, running) => ({ at: time(ms), running });
  // Every `every`th slot has no pass. Of the rest, `idle` spread evenly have a worker at an earlier pass
  // and none at the last; the others have none in the standing batch and one in the named batch.
  const passes = (every, idle) => {
    const slots = Array.from({ length: (TO - FROM) / SLOT }, (_, i) => i).filter((i) => i % every !== 5).map((i) => FROM + i * SLOT);
    const isIdle = (k) => (k * idle) % slots.length < idle;
    return {
      standing: slots.flatMap((s, k) => [pass(s + 5 * MIN, isIdle(k) ? 1 : 0), pass(s + 20 * MIN, 0)]),
      named: slots.map((s, k) => pass(s + 10 * MIN, isIdle(k) ? 0 : 1)),
    };
  };
  const stuck = (key, from, to, o = {}) => ({ key, batch: null, cause: 'park: question', start: time(from), end: to && time(to), recorded: time(to ?? from), ...o });
  const both = [stuck('V-1', FROM - DAY, null), stuck('V-1', FROM - DAY, FROM + 8 * DAY), stuck('V-2', FROM + 7 * DAY, null)];
  const repos = [{ slug: 'acme__voicepa', gh: 'acme/voicepa', levers: null }, { slug: 'acme__pr-ninja', gh: 'acme/pr-ninja', levers: null }, { slug: 'acme__quiet', gh: 'acme/quiet', levers: null }, { slug: 'acme__gone', gh: 'acme/gone', levers: null }];
  const files = Object.fromEntries([['acme__voicepa', 37, 401], ['acme__pr-ninja', 39, 424]].flatMap(([slug, every, idle]) => {
    const p = passes(every, idle);
    return [[`${slug}/passes.jsonl`, jsonl(p.standing)], [`${slug}/batches/.done/fast/passes.jsonl`, jsonl(p.named)], [`${slug}/stuck-intervals.jsonl`, jsonl(both)]];
  }));
  // An interval left open in a batch that has gone closes at that batch's last pass.
  files['acme__gone/passes.jsonl'] = jsonl([pass(TO - 2 * SLOT, 0), pass(TO - SLOT, 0)]);
  files['acme__gone/stuck-intervals.jsonl'] = jsonl([stuck('G-1', FROM, null, { batch: 'old', created: time(FROM) })]);
  files['acme__gone/stuck-passes.json'] = JSON.stringify({ [`old\0${time(FROM)}`]: time(TO - SLOT - MIN) });
  const v = V.buildView({ ...machine({ repos, files }), now: TO, tz: 'UTC' });
  const weeks = (name) => v.panels.idle_work.repos.find((r) => r.name === name).weeks;
  const sum = (name, k) => weeks(name).reduce((n, x) => n + (x[k] ?? 0), 0);
  const near = (got, want) => Math.abs(got - want) <= want * 0.05;
  t('DS-1818 AC2 voicepa: 401 of 683 slots, the review\'s 200 h within 5%', j([sum('voicepa', 'idle_hours'), sum('voicepa', 'counted_hours'), near(sum('voicepa', 'idle_hours'), 200)]), j([200.5, 341.5, true]));
  t('DS-1818 AC2 pr-ninja: 424 of 684 slots, the review\'s 212 h within 5%', j([sum('pr-ninja', 'idle_hours'), sum('pr-ninja', 'counted_hours'), near(sum('pr-ninja', 'idle_hours'), 212)]), j([212, 342, true]));
  t('DS-1818 AC1 the hours fall in their own weeks', j(weeks('voicepa').map((x) => x.idle_hours != null)), j([false, false, false, false, true, true, true]));
  t('DS-1818 AC3 a repo with no passes shows no data every week, not 0', j([...new Set(weeks('quiet').map((x) => `${x.idle_hours} ${x.reason}`))]), j(['null no pass ran in it']));
  t('DS-1818 a gone batch\'s open interval closes at its last pass', j([weeks('gone').at(-1).idle_hours, weeks('gone').at(-1).counted_hours]), j([0.5, 1]));
  // In a repo that uses cloud workers, a pass from before they were recorded says nothing of idle.
  const cloudy = (over) => V.buildView({ ...machine({ repos: [repos[3]], files: { ...Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith('acme__gone/'))), ...over } }), now: TO, tz: 'UTC' }).panels.idle_work.repos[0].weeks.at(-1);
  const ended = { 'acme__gone/cloud-archived.json': JSON.stringify({ ended: [{ session: 'session_1', key: 'G-1', at: time(FROM), via: 'finished' }] }) };
  t('a repo with an ended cloud session leaves those hours out, saying why', j([cloudy({}).idle_hours, cloudy(ended).idle_hours, cloudy(ended).reason]), j([0.5, null, 'its passes did not record cloud sessions']));
  t('DS-1818 the Trends slice carries it', S.trendsSlice(v).idle_work?.repos.length, 4);
  t('DS-1818 with no passes anywhere the panel is empty', view(machine()).panels.idle_work.state, 'empty');
}

{
  // The quota panel: each shipped ticket's use of the limits, its band from the ticket's Size, and the
  // Trends slice carries it for this computer only.
  const S = await import('../desk/bin/levers-slices.mjs');
  const Q = await import('../desk/bin/quota-per-ticket.mjs');
  const M = 'claude-opus-test', A = 'a@example.com';
  const out = (units) => ({ [M]: { input: 0, output: units * 20_000, cache_read: 0, cache_write: 0 } });
  const quotaInputs = {
    lines: [{ repo: DS, ticket: 'DS-1', account: A, models: out(2), tokens: out(2)[M] }], requests: [], weights: { logins: { bench: { fitted_at: '2026-12-01', models: { [M]: { output: 50 } } } } },
    shipped: (slug) => (slug === DS ? [{ key: 'DS-1', merged_at: iso(10 * HOUR), band: 'L' }, { key: 'DS-2', merged_at: iso(5 * HOUR), band: 'XXL', location: 'cloud' }, { key: 'DS-3' }] : []),
  };
  const q = view(machine(), { quotaInputs }).panels.quota;
  t('DS-1446 the panel reads the merged tickets only, each with its Size as its band', j([q.state, q.tickets.map((x) => [x.key, x.band])]), j(['ok', [['DS-1', 'L'], ['DS-2', Q.UNSIZED]]]));
  t('DS-1446 AC7 a cloud ticket with no captured line reads incomplete', q.tickets.find((x) => x.key === 'DS-2').state, Q.INCOMPLETE);
  t('DS-1446 AC1 with no readings, the ticket\'s use is not enough data, never 0', q.tickets[0].accounts[A].seven_day.reason, Q.NOT_ENOUGH);
  t('DS-1446 the Trends slice carries it', S.trendsSlice(view(machine(), { quotaInputs })).quota?.tickets.length, 2);
  t('DS-1446 with no weights on record the panel says so', view(machine(), { quotaInputs: { ...quotaInputs, weights: {} } }).panels.quota.note, Q.NO_WEIGHTS);
  t('DS-1446 transcripts still being read: the panel says so', view(machine(), { quotaInputs: { ...quotaInputs, pending: 2 } }).panels.quota.note, Q.READING);
}

// DS-2033: the trends read every repo's queues and merge records, one repo on auto and three not, each merge
// once, and never lever evidence.
{
  const { shippedRows } = await import('../desk/bin/shipments.mjs');
  const { trendsSlice } = await import('../desk/bin/levers-slices.mjs');
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const WEB = 'acme__studia-web', AI = 'acme__ai-agents', ZD = 'acme__studia-zendesk';
  const base = scratch('levers-view-shipped-');
  const at = (d, h = 0) => iso(d * DAY - h * HOUR);
  const batch = (slug, name = null) => { const dir = join(base, slug, name ?? 'standing'); return { name, queue: join(dir, 'queue.json'), state: dir }; };
  const queue = (b, live, archived = {}) => {
    const keyed = (ts) => ({ tickets: Object.fromEntries(Object.entries(ts).map(([key, x]) => [key, { key, state: 'done', ...x }])) });
    w(b.queue, JSON.stringify(keyed(live)));
    w(join(b.state, 'queue.archive.json'), JSON.stringify(keyed(archived)));
  };
  // One worker round of `key`, started at `start` and last written at `end`. No `usd` is a run with no result line.
  const round = (b, key, n, { start, end, usd }) => {
    const session = `${key}-${n}`;
    const file = join(b.state, 'logs', n ? `${key}.log.round${n}` : `${key}.log`);
    w(file, [{ type: 'desk_spawn', session, at: start }, { type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } },
      ...(usd == null ? [] : [{ type: 'result', total_cost_usd: usd, duration_ms: 1000, modelUsage: { m: { inputTokens: 1000, outputTokens: 10 } } }])].map((x) => `${JSON.stringify(x)}\n`).join(''));
    utimesSync(file, new Date(end), new Date(end));
    const runs = join(b.state, 'workers', `${key}.runs.jsonl`);
    mkdirSync(dirname(runs), { recursive: true });
    writeFileSync(runs, `${JSON.stringify({ ticket: key, session, at: start })}\n`, { flag: 'a' });
  };
  // A ticket admitted, run once for `usd` and merged, the merge an hour after its admission and 30 minutes
  // after its start.
  const shippedAs = (pr, d, o = {}) => ({ added_at: at(d), merged_at: at(d, 1), result: { pr }, merge: { pr, at: at(d, 1), base: 'main' }, ...o });
  const shipped = (b, key, d, pr, { usd = 10, ...o } = {}) => {
    round(b, key, 0, { start: at(d, 0.5), end: at(d, 0.8), usd });
    return shippedAs(pr, d, o);
  };

  const ds = batch(DS), dsEpic = batch(DS, 'epic (archived)'), web = batch(WEB), ai = batch(AI), zd = batch(ZD);
  const once = shipped(ds, 'DS-1', 5, 101);
  // Admitted again after merging, and merged a second PR: the live row's; the first is only in the archive.
  round(ds, 'DS-3', 1, { start: at(9, 0.5), end: at(9, 0.8), usd: 4 });
  round(ds, 'DS-3', 0, { start: at(4, 0.5), end: at(4, 0.8), usd: 6 });
  // Sent round again in one admission: three PRs kept, one dated by the row, one by merge-stages, one never merged.
  round(ds, 'DS-4', 1, { start: at(8, 0.5), end: at(8, 0.8), usd: 3 });
  round(ds, 'DS-4', 2, { start: at(7, 0.5), end: at(7, 0.8), usd: 5 });
  round(ds, 'DS-4', 0, { start: at(6, 0.5), end: at(6, 0.8), usd: 7 });
  queue(ds, {
    'DS-1': once,
    'DS-2': { state: 'triaged', added_at: at(2), first_added_at: at(5), earlier_added_at: [at(5)] },
    'DS-3': { added_at: at(4), first_added_at: at(9), earlier_added_at: [at(9)], merged_at: at(4, 1), result: { pr: 104 }, merge: { pr: 104, at: at(4, 1) }, fix_tries: [{ at: at(4, 0.7), kind: 'checks' }] },
    'DS-4': { added_at: at(8), merged_at: at(8, 1), merged_pr: [105, 106, 107], result: { pr: 108 }, merge: { pr: 108, at: at(6, 1) }, fix_tries: [{ at: at(8, 0.7), kind: 'checks' }, { at: at(6, 0.7), kind: 'review' }] },
    'DS-5': shipped(ds, 'DS-5', 5, 109, { admitted_by: 'base-red', usd: 2.5 }),
    // A repair still at work: it has merged nothing, and what it spent is a repair's all the same.
    'DS-11': (() => { round(ds, 'DS-11', 0, { start: at(1, 0.5), end: at(1, 0.8), usd: 1.5 }); return { state: 'running', added_at: at(1), admitted_by: 'base-red' }; })(),
    'DS-6': { ...shipped(ds, 'DS-6', 5, 110), added_at: at(3) },
    'DS-7': shipped(ds, 'DS-7', 5, 111, { usd: null, fix_tries: [{ at: at(5, 0.6), kind: 'checks' }] }),
    'DS-8': { added_at: at(6), merged_at: at(6, 1), merged_pr: 112, result: { pr: 113 }, done_by: null },
    'DS-9': { added_at: at(6), merged_at: at(5, 1), done_by: { pr: 101 } },
    'DS-10': { added_at: at(9), merged_at: at(9, 1), merged_pr: [114, 115], result: { pr: 116 }, merge: { pr: 116, at: at(7, 1) } },
  }, {
    'DS-2': shipped(ds, 'DS-2', 5, 102),
    'DS-3': { added_at: at(9), merged_at: at(9, 1), result: { pr: 103 }, merge: { pr: 103, at: at(9, 1) } },
  });
  w(join(ds.state, 'merge-stages.jsonl'), jsonl([
    { key: 'DS-4', pr: 106, merged: at(7, 1) }, { key: 'DS-4', pr: 107, unmerged: true }, { key: 'DS-99', pr: 199, merged: at(5) },
  ]));
  queue(dsEpic, {}, { 'DS-1': once });
  queue(web, { 'WEB-1': shipped(web, 'WEB-1', 5, 201, { usd: 20 }), 'WEB-2': shipped(web, 'WEB-2', 3, 202, { usd: 30 }) });
  queue(ai, { 'AI-1': shipped(ai, 'AI-1', 5, 301, { usd: 40 }) });
  queue(zd, {}, { 'ZD-1': shipped(zd, 'ZD-1', 5, 401, { usd: 50 }) });
  const batches = { [DS]: [ds, dsEpic], [WEB]: [web], [AI]: [ai], [ZD]: [zd] };
  const read = (slug) => { const memo = V.spendMemo(join(base, `${slug}.json`)); const got = shippedRows(slug, batches[slug], NOW, memo); memo.save(); return got; };
  const m = machine({ repos: autoRepos });
  const v = view(m, { shippedInputs: (r) => read(r.slug) });
  const by = (name) => v.panels.trends.by_repo.find((r) => r.repo === name);
  const own = read(DS);
  const prsOf = (key) => own.rows.filter((r) => r.key === key).map((r) => r.pr);
  const rowOf = (pr) => own.rows.find((r) => r.pr === pr);

  t('DS-2033 AC1 one repo on auto and three not: merged tickets of all four are in the trends', j(v.panels.trends.by_repo.map((r) => [r.repo, r.coverage.shipments > 0]).sort()),
    j([['ai-agents', true], ['desk-skills', true], ['studia-web', true], ['studia-zendesk', true]]));
  t('DS-2033 AC1 every repo\'s together are each repo\'s added up', v.panels.trends.coverage.shipments, v.panels.trends.by_repo.reduce((n, r) => n + r.coverage.shipments, 0));
  const none = view(machine({ repos: REPOS.map((r) => ({ ...r, levers: '`none`' })) }), { shippedInputs: (r) => read(r.slug) });
  t('DS-2033 AC1 enrolling a repo changes no figure', j(none.panels.trends.metrics), j(v.panels.trends.metrics));
  const evidenced = view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-900', 2, { cost: 999 })]) }), { shippedInputs: (r) => read(r.slug) });
  t('DS-2033 AC1 nor does lever evidence', j(evidenced.panels.trends.metrics), j(v.panels.trends.metrics));

  t('DS-2033 AC2 a repo\'s figures are its own tickets\' alone', j([by('studia-web').metrics.cost.callouts.to_date, by('studia-web').metrics.cost.counts.to_date]), '[25,2]');
  t('DS-2033 AC2 against its own baseline, never another repo\'s', j([by('desk-skills').metrics.cost.baseline.value, by('studia-web').metrics.cost.baseline.value, by('studia-web').metrics.cost.baseline.reason]), '[17.52,null,"no baseline recorded"]');
  t('DS-2033 AC2 the page of one repo names it on every chart', (renderPages(v)['trends-studia-web.html'].match(/<h3 id="t-(cost|time|tokens|fixes|prompts)">[^<]+<\/h3><span class="sub">studia-web<\/span>/g) ?? []).length, 5);

  t('DS-2033 AC3 a ticket in a live batch and an archived copy of it is one shipment', j(prsOf('DS-1')), '[101]');
  t('DS-2033 AC4 admitted again after merging, with no second merge: one shipment', j(prsOf('DS-2')), '[102]');
  const two = shippedRows(DS, [(() => { const b = batch(DS, 'two'); queue(b, { 'DS-2': { state: 'triaged', added_at: at(2), earlier_added_at: [at(5)] } }, { 'DS-2': shipped(b, 'DS-2', 5, 102) }); return b; })()], NOW, V.spendMemo(join(base, 'two.json')));
  t('DS-2033 AC4 and two admissions', j([two.rows.length, two.admissions]), '[1,2]');

  t('DS-2033 AC5 two merges of different PRs over two admissions are two shipments, each its own spend', j(prsOf('DS-3').map((pr) => [pr, rowOf(pr).cost])), '[[103,4],[104,6]]');
  t('DS-2033 AC5 each with its own fix tries', j([rowOf(103).fix_tries, rowOf(104).fix_tries]), '[0,1]');
  t('DS-2033 AC5 three merges in one admission: the middle one dated by merge-stages, a kept PR that never merged left out', j(prsOf('DS-4').map((pr) => [pr, rowOf(pr).cost, rowOf(pr).fix_tries])), '[[105,3,1],[106,5,0],[108,7,1]]');

  const gaps = own.gaps.map((g) => [g.key, g.pr, g.merged_at, g.why]);
  t('DS-2033 AC6 a merge before any admission, one with no ticket and one with no date are gaps, each saying why', j(gaps.sort((a, b) => a[1] - b[1])), j([
    ['DS-6', 110, at(5, 1), 'no admission is recorded before it merged'], ['DS-10', 115, null, 'the queue kept its PR but no merge date'], ['DS-99', 199, at(5), 'no queue record of the ticket is left']]));
  t('DS-2033 AC6 and none is counted', j([prsOf('DS-6'), prsOf('DS-99'), prsOf('DS-10')]), '[[],[],[114,116]]');
  t('DS-2033 AC6 the page lists them', /<ul class="gaps">[^]*?<li>DS-6, PR #110, merged 10 Nov: no admission is recorded before it merged<\/li>/.test(renderPages(v)['trends-desk-skills.html']), true);
  t('DS-2033 a ticket finished by another\'s PR is no shipment of its own', j(prsOf('DS-9')), '[]');
  t('DS-2033 a PR opened since the merge is not the one that merged', j(prsOf('DS-8')), '[112]');

  const d = by('desk-skills');
  t('DS-2033 AC7 a red-base repair is in no per-ticket figure', j([own.rows.some((r) => r.key === 'DS-5'), d.coverage.shipments]), j([true, own.rows.length - 2]));
  t('DS-2033 AC7 and its spend is on its own line, with that of one not merged', j(d.coverage.repairs), '{"tickets":2,"usd":4,"unknown":0}');
  t('DS-2033 AC7 on the page too', renderPages(v)['trends.html'].includes('Red-base repairs: $4.00 on 2 repairs, merged or not. They are in no chart.'), true);
  // The cards under the charts: a ticket two batches hold is one, and a repair is none.
  const copies = [{ key: 'DS-1', merged_at: at(5, 1), added_at: at(5), band: 'M' }, { key: 'DS-1', merged_at: at(5, 1), added_at: at(5), band: 'M' }, { key: 'DS-5', merged_at: at(5, 1), added_at: at(5), admitted_by: 'base-red' }];
  const mineOnly = (slug) => (slug === DS ? copies : []);
  const cards = view(m, { shippedInputs: (r) => read(r.slug), holdInputs: { tickets: mineOnly, lines: [] }, quotaInputs: { lines: [], requests: [], weights: {}, shipped: mineOnly } }).panels;
  t('DS-2033 AC3, AC7 the hold hours and usage limits count a ticket once and no repair', j([cards.hold_hours.shipped, cards.quota.tickets.map((x) => x.key)]), '[1,["DS-1"]]');

  // DS-7's run left no result, so its cost is not whole.
  const merged = own.rows.filter((r) => !r.base_red_repair);
  t('DS-2033 AC8 a ticket with an incomplete cost counts for fix tries and time', j([d.metrics.fixes.excluded.total, merged.filter((r) => r.fix_tries > 0).some((r) => r.key === 'DS-7'), d.metrics.time.excluded.by_reason]), j([0, true, { no_start: 3 }]));
  t('DS-2033 AC8 and cost says how many it leaves out', j(d.metrics.cost.excluded.by_reason), '{"cost_incomplete":1,"cost_not_recorded":3}');
  t('DS-2033 AC8 on its chart', renderPages(v)['trends-desk-skills.html'].includes(`Leaves out 4 of ${merged.length} tickets: 3 with no cost recorded; 1 whose cost desk couldn’t read in full.`), true);

  // The cards under the charts narrow to the picked repo, and the machine's own figures are left off its page.
  const only = trendsSlice(v, 'studia-web');
  t('DS-2033 AC2 the idle hours are the picked repo\'s', j(only.idle_work.repos.map((r) => r.name)), '["studia-web"]');
  t('DS-2033 AC2 a slice of one repo carries no machine-wide usage figure', j(['calibration', 'days', 'weeks'].filter((k) => k in only.quota)), '[]');
  // Tickets whose records name another repo's PR, a cloud session of another round, a batch they were moved
  // from, or a PR still open.
  {
    const slug = 'acme__edge';
    const src = batch(slug, 'src'), dest = batch(slug), old = { ...batch(slug, 'old (archived)'), archived: 'old' };
    const other = 'https://github.com/acme/other/pull/120';
    round(dest, 'E-2', 1, { start: at(9, 0.5), end: at(9, 0.8), usd: 1 });
    round(dest, 'E-2', 0, { start: at(7, 0.5), end: at(7, 0.8), usd: 6 });
    round(dest, 'E-3', 0, { start: at(6, 0.5), end: at(6, 0.8), usd: 8 });
    round(src, 'E-4', 0, { start: at(5, 0.1), end: at(5, 0.3), usd: 20 });
    round(dest, 'E-4', 0, { start: at(5, 0.6), end: at(5, 0.8), usd: 1 });
    queue(src, {});
    queue(dest, {
      'E-1': { added_at: at(5), merged_at: at(5, 1), result: { pr: 120 }, merge: { pr: 120, at: at(5, 1) }, pr_status: { pr: 120, state: 'MERGED', merged_at: at(5, 1), url: other } },
      'E-2': { added_at: at(9), merged_at: at(9, 1), merged_pr: 121, result: { pr: 122 }, merge: { pr: 122, at: at(7, 1) }, location: 'cloud', cloud: { session: 's2', started: at(9, 0.2) } },
      'E-3': { state: 'running', added_at: at(6), merged_at: at(6, 1), merged_pr: 123, merge: { pr: 123, at: at(6, 1) }, location: 'cloud', cloud: { session: 's3', started: at(2) } },
      'E-4': shippedAs(124, 5, { moved_from: { batch: 'src', at: at(5, 0.5), admitted: [at(5)] } }),
      'E-5': { state: 'running', added_at: at(5), merged_at: at(5, 1), merged_pr: [125, 126], result: { pr: 126 }, merge: { pr: 125, at: at(5, 1) }, pr_status: { pr: 126, state: 'OPEN' } },
      'E-6': shippedAs(127, 4, { moved_from: { batch: 'src', at: at(4), admitted: [at(8), at(6)] } }),
      'E-7': shipped(dest, 'E-7', 3, 128, { usd: 9, moved_from: { batch: 'old', at: at(3), admitted: [at(4)] } }),
      'E-8': shipped(dest, 'E-8', 3, 129, { usd: 9, moved_from: { batch: 'gone', at: at(3), admitted: [at(4)] } }),
    });
    queue(old, {});
    w(join(dest.state, 'merge-stages.jsonl'), jsonl([{ key: 'E-1', pr: 120, merged: at(20) }]));
    w(join(dest.state, 'ledger', 'events.jsonl'), jsonl([
      { type: 'moved', data: { from: 'a', to: 'src' } }, { type: 'legacy_set', data: { fields: { added_at: at(6) } } },
    ].map((e, i) => ({ v: 1, seq: i + 1, id: `e${i}`, at: at(6), batch: 'src', key: 'E-6', by: 'test', ...e }))));
    const got = shippedRows(slug, [src, dest, old], NOW, V.spendMemo(join(base, 'edge.json')));
    const of = (pr) => got.rows.find((r) => r.pr === pr);
    t('DS-2033 a ticket finished on another repo\'s PR keeps its own date, not that of this repo\'s PR of the number', of(120).merged_at, at(5, 1));
    t('DS-2033 a cloud session is the merge\'s it ran for, and the later one\'s local cost is whole', j([121, 122].map((pr) => [of(pr).location, of(pr).cost_complete, of(pr).cost])), '[["cloud",false,1],["local",true,6]]');
    t('DS-2033 a session of a later round is not this merge\'s, whose own may be gone, so its cost is not called whole', j([of(123).location, of(123).cost_complete, of(123).cost]), '["local",false,8]');
    t('DS-2033 a ticket moved with its PR keeps what it spent and when it started in the batch it left', j([of(124).cost, of(124).cost_complete, of(124).starts, of(124).start_records.map((s) => s.at)]), j([21, true, 2, [at(5, 0.1), at(5, 0.6)]]));
    t('DS-2033 one moved from a batch since archived keeps its whole cost; from a batch that is gone, what it ran there is not known', j([128, 129].map((pr) => [of(pr).cost, of(pr).cost_complete])), '[[9,true],[9,false]]');
    t('DS-2036 a ticket moved between batches keeps every run\'s session and dollars, and the span they are counted over', j([of(124).run_costs, of(121).counted]),
      j([[{ session: 'E-4-0', usd: 20 }, { session: 'E-4-0', usd: 1 }], { from: at(9), until: at(9, 1) }]));
    t('DS-2036 AC5 its runs on a model with no price are in the split, unpriced', j(of(124).cost_split.no_price), '{"tokens":2020,"models":["m"]}');
    t('DS-2033 a PR still open is no merge desk can\'t date', j(got.gaps), '[]');
    t('DS-2033 a ticket moved twice was admitted once', j([of(127).admitted_at, got.admissions]), j([at(8), 8]));
  }

  // The week of 2 November's admissions, whatever became of them, each over the 7 days after its own.
  {
    const { admissionWeeks } = await import('../desk/bin/admission-weeks.mjs');
    const b = batch(DS, 'weeks');
    const run = (key, n, d, usd, end = at(d, 0.8)) => round(b, key, n, { start: at(d, 0.5), end, usd });
    run('K-1', 1, 12, 10); run('K-1', 0, 4, 99);
    run('K-2', 1, 11, 4); run('K-2', 0, 10, null);
    run('K-3', 0, 11, 6);
    run('K-4', 1, 13, 5); run('K-4', 0, 4, 20);
    run('K-5', 0, 10, 2);
    run('K-6', 0, 10, 3);
    run('K-7', 1, 12, 1); run('K-7', 0, 9, 7);
    run('K-8', 0, 10, 8);
    run('K-9', 0, 10, 30, at(1));
    run('K-10', 0, 2, 9);
    queue(b, {
      'K-1': { added_at: at(12), merged_at: at(12, 1), result: { pr: 501 }, merge: { pr: 501, at: at(12, 1) } },
      'K-2': { added_at: at(11), state: 'running' },
      'K-3': { added_at: at(11), state: 'failed', failed: { at: at(9) } },
      'K-4': { added_at: at(13), merged_at: at(4, 1), result: { pr: 504 }, merge: { pr: 504, at: at(4, 1) } },
      'K-6': { added_at: at(10), state: 'running', admitted_by: 'base-red' },
      'K-7': { added_at: at(9), earlier_added_at: [at(12)], state: 'triaged' },
      'K-8': { added_at: at(10), state: 'failed', failed: { at: at(2) } },
      'K-9': { added_at: at(10), state: 'running' },
      'K-10': { added_at: at(2), merged_at: at(2, 1), result: { pr: 510 }, merge: { pr: 510, at: at(2, 1) } },
    }, { 'K-5': { added_at: at(10), archived_at: at(9) } });
    const call = (d, usd, o = {}) => ({ repo: DS, ticket: null, at: at(d), usd, ...o });
    const holdInputs = {
      tickets: () => [], lines: [{ repo: DS, ticket: 'GONE', run: 'r1', usd: 1.1, preflight_usd: 0.1, ended_at: at(8) }, { repo: DS, ticket: 'K-1', run: 'r2', usd: 70, ended_at: at(8) }],
      calls: [call(14, 5, { ticket: 'K-0' }), call(10, 0.4), call(9, null), call(9, 5, { ticket: 'K-1' }), call(9, 50, { of_run: 'r2' })],
    };
    const got = shippedRows(DS, [b], NOW, V.spendMemo(join(base, 'weeks.json')));
    const wv = view(m, { shippedInputs: (r) => (r.slug === DS ? got : { rows: [], admissions: 0, gaps: [], errors: [] }), holdInputs });
    const weeks = wv.panels.trends.by_repo.find((r) => r.repo === 'desk-skills').admitted_weeks;
    const wk = weeks.at(-2), nu = (x) => [x.n, x.usd];
    t('DS-2037 AC1 a week\'s merged, open and failed tickets, each with its count and its dollars in its first 7 days', j([wk.week, nu(wk.merged), nu(wk.open), nu(wk.failed)]), '["2026-11-02",[1,10],[6,25],[1,6]]');
    t('DS-2037 AC1 one finished with no merge is on its own', j(nu(wk.finished)), '[1,2]');
    const ends = (key) => got.followed.filter((x) => x.key === key).map((x) => [x.end, x.cost]);
    t('DS-2037 AC1 merged or failed after its 7 days: it was open at the end of them, and later spend is left out', j([ends('K-4'), ends('K-8')]), '[[["open",5]],[["open",8]]]');
    t('DS-2037 AC2 every admission counts, a ticket admitted twice as two, no dollar in both', j([nu(wk.all), wk.per_admission, ends('K-7')]), '[[9,43],4.78,[["open",1],["open",7]]]');
    t('DS-2037 AC3 a run with no cost, or one still going at the end of the 7 days, leaves a cost incomplete', j([wk.all.incomplete, got.followed.filter((x) => !x.cost_complete).map((x) => x.key)]), '[2,["K-2","K-9"]]');
    t('DS-2037 AC4 a red-base repair is in no ticket\'s line', j(nu(wk.repairs)), '[1,3]');
    t('DS-2037 AC4 runs tied to no ticket: calls about none, and sessions of one no queue holds', j(wk.untied), '{"n":3,"usd":1.6,"unknown":1,"partial":false}');
    t('DS-2037 AC4 before the ledger recorded calls they are not known, never none', j(weeks.at(-3).untied) + j(weeks.at(-4).untied), '{"n":0,"usd":0,"unknown":0,"partial":true}{"n":null}');
    t('DS-2037 AC5 this week is maturing, last week is not', j([weeks.at(-1).maturing, wk.maturing, weeks.at(-1).all.n]), '[true,false,1]');
    const late = admissionWeeks({ followed: [{ key: 'L', at: at(6.9), end: 'open', cost: 1, cost_complete: true }], untied: [], first: '2026-11-08', callsFrom: null, now: NOW, tz: 'UTC' });
    t('DS-2037 AC5 a finished week matures only once its last ticket has had its 7 days', j([late.at(-2).week, late.at(-2).maturing]), '["2026-11-02",true]');
    t('DS-2037 a week before desk recorded a ticket has no figure', j([weeks.length, weeks[0].reason]), j([7, 'before desk’s first recorded ticket']));
    t('DS-2037 one repo\'s slice carries its own weeks', j([trendsSlice(wv, 'studia-web').admitted_weeks[0].reason, trendsSlice(wv).admitted_weeks.at(-2).all.n]), '["no ticket recorded yet",9]');

    const page = renderPages(wv)['trends-desk-skills.html'];
    const heads = [...cardOf(page, 't-admitted').matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/g)].map((x) => x[1]);
    const rowAt = (name) => cells(page, 't-admitted').find((r) => r[0].startsWith(name));
    const line = (name) => rowAt(name).at(-2);
    t('DS-2037 AC5 the page labels a maturing week', j(heads.slice(-2)), '["2 Nov","9 Nov, maturing"]');
    t('DS-2037 AC1, AC2 the page shows each group and the spend per admission', j(['Merged', 'Still open', 'Failed', 'Every admission', 'Spend per admission'].map(line)),
      '["$10.00 1 ticket","≥ $25.00 6 tickets","$6.00 1 ticket","≥ $43.00 9 admissions","≥ $4.78"]');
    t('DS-2037 AC3 the page says how many costs are incomplete and that the total is a minimum', j([line('Cost not known in full'), rowAt('Cost not known in full')[0].endsWith('≥ marks a total that is a minimum')]), '["2 of 9",true]');
    t('DS-2037 AC4 the page gives repairs and runs tied to no ticket a line each', j(['Red-base repairs', 'Runs tied to no ticket'].map(line)), '["$3.00 1 repair","≥ $1.60 3 runs 1 not priced"]');
  }

  // Where each ticket admitted on 5 November stood 7 days on, where its row has been written since.
  {
    const slug = 'acme__stood', b = batch(slug);
    const pr = (n, state) => ({ result: { pr: n }, pr_status: { pr: n, state } });
    queue(b, {
      'S-1': { added_at: at(10), state: 'done', updated_at: at(9), ...pr(601, 'OPEN') },
      'S-2': { added_at: at(10), state: 'done', updated_at: at(1), result: { pr: 602 } },
      'S-3': { added_at: at(10), state: 'done', updated_at: at(9), ...pr(603, 'CLOSED') },
      'S-4': { added_at: at(10), state: 'done', updated_at: at(1) },
      'S-5': { added_at: at(10), state: 'triaged', requeued_at: at(1), failed: null },
      'S-6': { added_at: at(10), state: 'failed', requeued_at: at(2), failed: { at: at(1) } },
      'S-7': { added_at: at(10), state: 'triaged', requeued_at: at(1), failed: null },
      'S-8': { added_at: at(10), state: 'failed', requeued_at: at(9), failed: { at: at(8) } },
      'S-9': { ...shippedAs(609, 10), merged_at: at(1), merge: { pr: 609, at: at(1) }, state: 'done', updated_at: at(1), failed: { at: at(8) } },
      'S-10': { added_at: at(10), state: 'done', updated_at: at(1), failed: { at: at(8) } },
      'S-11': { added_at: at(10), state: 'done', updated_at: at(1), failed: { at: at(8) }, ...pr(611, 'OPEN') },
      'S-12': { added_at: at(10), state: 'done', updated_at: at(5), failed: { at: at(8) } },
    });
    const ev = (d, key, type, data = {}) => ({ at: at(d), key, type, data });
    w(join(b.state, 'ledger', 'events.jsonl'), jsonl([
      ev(9, 'S-4', 'finished', { pr: null, fields: null }), ev(8, 'S-5', 'failed', { subtype: 'x' }), ev(8, 'S-6', 'legacy_set', { fields: { state: 'failed' } }),
      ev(7, 'S-5', 'pr_opened', { pr: 605, head_sha: 'abcdef1' }), ev(1, 'S-5', 'requeued'), ev(2, 'S-6', 'requeued'),
      ev(8, 'S-9', 'failed', { subtype: 'x' }), ev(1, 'S-9', 'legacy_set', { fields: { state: 'done' } }), ev(8, 'S-11', 'failed', { subtype: 'x' }), ev(5, 'S-11', 'legacy_set', { fields: { state: 'done' } }),
    ].map((e, i) => ({ v: 1, seq: i + 1, id: `s${i}`, batch: null, by: 'test', ...e }))));
    const got = shippedRows(slug, [b], NOW, V.spendMemo(join(base, 'stood.json')));
    const end = (...keys) => j(keys.map((k) => got.followed.find((x) => x.key === k).end));
    t('DS-2037 AC1 a done ticket is still open while its PR is, whenever its row was written', end('S-1', 'S-2'), '["open","open"]');
    t('DS-2037 AC1 one with no PR left to merge is finished, by the ledger where its row was written since', end('S-3', 'S-4'), '["finished","finished"]');
    t('DS-2037 AC1 a failure sent round again after its 7 days is still a failure, where the ledger holds it', end('S-5', 'S-6', 'S-7'), '["failed","failed","open"]');
    t('DS-2037 AC1 one sent round again within them that failed again is a failure', end('S-8'), '["failed"]');
    t('DS-2037 AC1 a failure a person shipped or closed out after its 7 days is one, by the ledger or else its row', end('S-9', 'S-10'), '["failed","failed"]');
    t('DS-2037 AC1 one recorded done within them is what it became', end('S-11', 'S-12'), '["open","finished"]');
  }

  // A second read takes each row from the cache and gives the same shipments.
  t('DS-2033 a second read gives the same shipments', j(read(DS).rows.map((r) => [r.pr, r.cost])), j(own.rows.map((r) => [r.pr, r.cost])));

  const admittedOf = (key) => own.admitted.filter((a) => a.key === key).map((a) => a.at);
  t('DS-2034 AC3 every admission is counted, merged or not, and a repair\'s never', j([admittedOf('DS-2'), admittedOf('DS-9'), admittedOf('DS-5'), admittedOf('DS-11')]), j([[at(5), at(2)], [at(6)], [], []]));
}

// DS-2034: a repo's cost since its levers started against before, by the day tickets were admitted, over those
// that merged within 7 days.
{
  const { compareCost, leversStart, sideOf } = await import('../desk/bin/before-levers.mjs');
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const AI = 'acme__ai-agents', WEB = 'acme__studia-web';
  const on = (slug, daysAgo) => ({ [`${slug}/levers.jsonl`]: jsonl([
    { v: 1, id: 'n', at: iso((daysAgo + 5) * DAY), repo: slug, kind: 'row_change', actor: 'ben', reason_code: 'row_change', before: null, after: 'none' },
    { v: 1, id: 'a', at: iso(daysAgo * DAY), repo: slug, kind: 'row_change', actor: 'ben', reason_code: 'row_change', before: 'none', after: 'auto' }]) });
  // `n` tickets admitted over the `days` days from `first` days ago back, costing `usd` on average and 0.8 of it
  // at the median.
  const some = (id, n, first, days, usd, slug = DS) => Array.from({ length: n }, (_, i) => row(`${id}-${i}`, first + (i % days), { slug, cost: usd * (i % 4 === 3 ? 1.6 : 0.8) }));
  const before = some('B', 40, 21, 15, 20);
  const extras = [
    row('LATE', 10, { merged: iso(DAY), cost: 500 }), row('PART', 10, { complete: false, cost: 500 }), row('OPEN', 10, { merged: null }),
    row('NEW-1', 1, { cost: 500 }), row('NEW-2', 3, { merged: null }),
  ];
  const files = (since) => ({
    ...on(DS, 20), ...evidence(DS, [...before, ...some('S', 40, 8, 12, since), ...extras]),
    ...on(AI, 20), ...evidence(AI, [...some('A', 12, 21, 6, 10, AI), ...some('C', 40, 8, 12, 90, AI)]),
    ...on(WEB, 3), ...evidence(WEB, [row('W-1', 2, { slug: WEB }), row('W-2', 1, { slug: WEB })]),
    [`${DS}/lever-evals.jsonl`]: jsonl([evalRow('wrappers', { on: 31, off: 31 })]),
  });
  const v = view(machine({ repos: autoRepos, files: files(22.8) }));
  const by = (view_, name) => view_.panels.trends.compared.find((c) => c.repo === name);
  const c = by(v, 'desk-skills');
  t('DS-2034 AC1 each side is the days tickets were admitted, up to the last whose tickets all had 7 days', j([c.before.from, c.before.to, c.since.from, c.since.to]), '["2026-10-11","2026-10-25","2026-10-27","2026-11-07"]');
  t('DS-2034 AC1, AC3 a merge on day 9 and an open ticket are admissions alone; an incomplete cost is a merge', j([c.since.admissions, c.since.merges, c.since.costed]), '[43,41,40]');
  t('DS-2034 AC3 each side gives its mean and median', j([c.before.mean, c.before.median, c.since.mean, c.since.median].map((x) => Math.round(x * 100) / 100)), '[20,16,22.8,18.24]');
  t('DS-2034 AC3 the ratio of means, inside its 90% interval', `${c.state} ${c.ratio.toFixed(2)} ${c.lo90 < c.ratio && c.ratio < c.hi90}`, 'ready 1.14 true');
  t('DS-2034 AC2 the days not yet followed for 7 days are apart, and in neither side', j(c.maturing), '{"from":"2026-11-12","to":"2026-11-14","admissions":2,"merges":1}');
  const small = by(v, 'ai-agents');
  t('DS-2034 AC4 a side under 30 merges with complete cost: too few, and no ratio', j([small.state, small.before.costed, small.since.costed, small.ratio, small.lo90, small.hi90]), '["too_few",12,40,null,null,null]');
  t('DS-2034 AC4 a repo with no ticket from before has too few, though its days since are maturing', j([by(v, 'studia-web').state, by(v, 'studia-web').ratio]), '["too_few",null]');
  t('DS-2034 a repo whose levers never started has no comparison', by(v, 'studia-zendesk') ?? null, null);
  t('DS-2034 the headline takes the repo that is ready, unnamed where it is the only one on auto', j([v.line.compared.repo, v.line.compared_named]), '["desk-skills",false]');
  const other = view(machine({ repos: autoRepos, files: { ...files(22.8), ...evidence(DS, []) } }));
  t('DS-2034 a headline about a repo that is not the one on auto names it', j([other.line.compared.repo, other.line.compared_named]), '["ai-agents",true]');

  const pages = renderPages(v);
  const text = (h) => h.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const card = (h) => text(/aria-labelledby="cmp-h">([^]*?)<\/section>/.exec(h)?.[1] ?? '');
  const head = /<h2 id="vh">([^<]*)</.exec(pages['index.html'])?.[1] ?? '';
  t('DS-2034 AC3 the headline gives the comparison with its interval', /^In desk-skills, tickets admitted since levers started cost 14% more than before \(90% interval: \d+%( less)? to \d+% more\)\.$/.test(head), true);
  t('DS-2034 AC3 the Overview shows both sides\' figures', [card(pages['index.html']).includes('|Before levers |admitted 11 Oct to 25 Oct|40|40|40|$20.00|$16.00|'), card(pages['index.html']).includes('|Since levers started |admitted 27 Oct to 7 Nov|43|41|40|$22.80|$18.24|')].join(), 'true,true');
  t('DS-2034 AC2 maturing days say so and give counts alone', card(pages['index.html']).includes('|Maturing |admitted 12 Nov to 14 Nov|2|1 so far|—|—|—|'), true);
  t('DS-2034 AC4 an undersized repo says there are too few, with no percentage', /In ai-agents, too few tickets have a complete cost to compare with before levers: 12 from before and 40 since, and each side needs 30\./.test(card(pages['index.html'])) && !/%/.test(card(pages['trends-ai-agents.html'])), true);
  t('DS-2034 a repo\'s Trends page holds its own comparison alone', `${card(pages['trends-ai-agents.html']).includes('In ai-agents')} ${card(pages['trends-ai-agents.html']).includes('In desk-skills')}`, 'true false');
  const far = view(machine({ repos: autoRepos, files: files(156) }));
  t('DS-2034 AC7 a cost 7.8 times what it was gives the number', renderPages(far)['index.html'].includes('since levers started cost 7.8 times as much as before'), true);

  const cost = (key, at, o = {}) => ({ key, admitted_at: at, merged_at: new Date(Date.parse(at) + HOUR).toISOString(), cost: 10, cost_why: null, ...o });
  const compare = (rows, more = {}) => compareCost({ admitted: rows.map((r) => ({ key: r.key, at: r.admitted_at })), rows, start: NOW - 30 * DAY, now: NOW, tz: 'UTC', ...more });
  const fresh = (n) => compare([...Array.from({ length: n }, (_, i) => cost(`P-${i}`, iso(20 * DAY + i * HOUR))), cost('Q-1', iso(2 * DAY))], { start: NOW - 5 * DAY });
  t('DS-2034 AC2, AC4 maturing only while waiting can fill every short side: 30 from before wait on the days since, 12 are too few', j([fresh(30), fresh(12)].map((x) => [x.state, x.ratio])), '[["maturing",null],["too_few",null]]');
  const edge = compare([cost('E-1', iso(7 * DAY)), cost('E-2', iso(7 * DAY - HOUR))]);
  t('DS-2034 AC2 a day is maturing while any of its tickets has had under 7 days', j([edge.since.admissions, edge.maturing.admissions]), '[0,2]');
  t('DS-2034 a merge exactly 7 days after admission counts, a moment later it does not', compare([cost('F-1', iso(20 * DAY), { merged_at: iso(13 * DAY) }), cost('F-2', iso(20 * DAY), { merged_at: iso(13 * DAY - 1) })]).since.merges, 1);
  t('DS-2034 the day levers started is split at the time they did', j(((x) => [x.before.admissions, x.since.admissions])(compare([cost('G-1', iso(30 * DAY + HOUR)), cost('G-2', iso(30 * DAY - HOUR))]))), '[1,1]');
  t('DS-2034 levers start at the first event that names, draws or turns on one', j([[], [{ kind: 'row_change', after: 'none', at: iso(9) }], [{ kind: 'freeze', at: iso(9) }, { kind: 'assign', at: iso(5) }], [{ kind: 'transition', lever: 'codex', to: 'trial', at: iso(7) }]].map(leversStart)), j([null, null, NOW - 5, NOW - 7]));
  t('DS-2034 a side only where the whole interval is on it', j([[1.1, 1.3], [0.7, 0.9], [0.9, 1.2]].map(([lo90, hi90]) => sideOf({ state: 'ready', lo90, hi90 })).concat(sideOf(small))), '["over","under","same",null]');
}

// DS-2034 AC5, AC6: merge-day series are labelled as such with no before-levers percentage, and the fix tries
// chart marks the day their count changed.
{
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const now = Date.parse('2026-12-10T09:00:00.000Z');
  const v = view(machine({ repos: autoRepos, files: evidence(DS, [row('DS-1', 3, { fix: 1 }), row('DS-2', 2, { fix: 2 })]) }), { now, generatedAt: now });
  const pages = renderPages(v);
  const cards = pages['trends.html'].match(/<section class="card tcard" aria-labelledby="t-(cost|time|tokens|fixes|prompts)">[^]*?<\/section>/g) ?? [];
  t('DS-2034 AC5 every trend chart and tile is labelled by merge day', `${cards.length} ${cards.every((c) => c.includes('By merge day'))} ${(pages['index.html'].match(/<span class="dot"><\/span>By merge day/g) ?? []).length}`, '5 true 4');
  t('DS-2034 AC5 and none gives a percentage against before levers', /% (more|less|fewer|faster|slower) than before levers/.test(pages['index.html'] + pages['trends.html']), false);
  const fixes = cards.find((c) => c.includes('t-fixes')) ?? '';
  t('DS-2034 AC6 no limit and no breach badge', /limit|s-fail|b-fail/.test(fixes) || /over their limit|Over the [\d.]+ limit/.test(pages['index.html']), false);
  t('DS-2034 AC6 28 November is marked in each range, and said under the chart', `${(fixes.match(/class="recount"/g) ?? []).length} ${fixes.includes('On 28 Nov, review repairs and conflicts became separate tries')}`, '3 true');
  t('DS-2034 AC6 on its tile too, and on no other chart', `${pages['index.html'].includes('counted differently before 28 Nov')} ${cards.filter((c) => c.includes('class="recount"')).length}`, 'true 1');
}

// The cost per ticket split by token kind for each period, what the parts leave unexplained, and the
// merged tickets' sessions in the worker logs against the usage ledger's.
{
  const { trendsSlice } = await import('../desk/bin/levers-slices.mjs');
  const { renderPages } = await import('../desk/bin/levers-page.mjs');
  const WEB = 'acme__studia-web';
  const kinds = (o) => ({ input: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, output: 0, ...o });
  const split = (tokens, usd, o = {}) => ({ tokens: kinds(tokens), usd: kinds(usd), no_lifetime: 0, no_price: { tokens: 0, models: [] }, ...o });
  // Merged on 5 November, in the last full week before Sunday 15 November.
  const ticket = (slug, key, cost, o = {}) => ({ slug, key, admitted_at: iso(10.5 * DAY), merged_at: iso(10 * DAY), location: 'local', cost, cost_complete: true, input: 5e6, start_records: [], starts: 1, denials: 0, fix_tries: 0,
    preflight_cost: 0, run_costs: [{ session: `s-${key}`, usd: cost }], counted: { from: iso(10.5 * DAY), until: null }, ...o });
  const rows = {
    [DS]: [
      ticket(DS, 'DS-1', 10, { preflight_cost: 0.5, cost_split: split({ cache_read: 9e6, output: 3e5 }, { cache_read: 2, output: 6 }, { no_lifetime: 40000, no_price: { tokens: 1000, models: ['claude-fable-5'] } }) }),
      ticket(DS, 'DS-2', 6, { cost_split: null }),
      ticket(DS, 'DS-3', 3, { cost_complete: false, cost_split: null }),
      ticket(DS, 'DS-4', 50, { base_red_repair: true, cost_split: null }),
    ],
    [WEB]: [ticket(WEB, 'WEB-1', 4, { cost_split: split({ cache_write_5m: 1e6 }, { cache_write_5m: 5 }) })],
  };
  const line = (repo, key, usd, o = {}) => ({ repo, ticket: key, session: `s-${key}`, usd, ended_at: iso(10 * DAY), ...o });
  const lines = [line(DS, 'DS-1', 10.25), line(WEB, 'WEB-1', 4), line(DS, 'DS-2', 2, { session: 'lost' }), line(DS, 'DS-9', 99), line(DS, 'DS-4', 50)];
  const v = view(machine(), { shippedInputs: (r) => ({ rows: rows[r.slug] ?? [], admissions: 0, gaps: [], errors: [] }), holdInputs: { tickets: () => [], lines } });
  const of = (repo) => v.panels.trends.by_repo.find((r) => r.repo === repo).cost_split;
  const ds = of('desk-skills').last_week, web = of('studia-web').last_week, all = v.panels.trends.cost_split.last_week;
  t('DS-2036 AC6 the parts and the gap add up to the period\'s cost, per ticket with a cost', j([ds.cost, ds.parts.cache_read.usd, ds.parts.output.usd, ds.preflight_usd, ds.gap]), '[8,1,3,0.25,3.75]');
  t('DS-2036 AC6 a gap below zero where the parts come to more', j([web.cost, web.parts.cache_write_5m.usd, web.gap]), '[4,5,-1]');
  t('DS-2036 AC6 the tickets merged, with a cost, and covered; a red-base repair is none of them', j([ds.tickets, all.tickets]), '[{"merged":3,"costed":2,"covered":1},{"merged":4,"costed":3,"covered":2}]');
  t('DS-2036 AC5 tokens with no lifetime or no price are counted apart', j([ds.no_lifetime, ds.no_price]), '[20000,{"tokens":500,"models":["claude-fable-5"]}]');
  t('DS-2036 AC6 the split is of the cost the chart shows', all.cost.toFixed(2), v.panels.trends.metrics.cost.callouts.last_week.toFixed(2));
  t('DS-2036 AC6 a period with no merge has no split, saying why', j(of('desk-skills').mtd.cost == null ? 'none' : of('ai-agents').last_week), j({ cost: null, reason: 'no data yet', tickets: { merged: 0, costed: 0, covered: 0 } }));

  const s = v.panels.data_quality.sessions;
  t('DS-2036 AC1 a session in both is matched, its difference in dollars shown', j(s.by_repo['desk-skills'].both), '{"sessions":1,"unread":0,"log_usd":10,"ledger_usd":10.25,"difference":0.25,"differ":1,"apart_usd":0.25}');
  t('DS-2036 AC2 one in only one of them is unmatched, with its dollars', j([s.by_repo['desk-skills'].log_only, s.by_repo['desk-skills'].ledger_only]), '[{"sessions":2,"unread":0,"usd":9},{"sessions":1,"unread":0,"usd":2,"cloud":0}]');
  t('DS-2036 every repo\'s sessions together', j([s.all.both.sessions, s.all.log_only.sessions, s.all.ledger_only.sessions]), '[2,2,1]');
  t('DS-2036 one repo\'s slice carries its own', j([trendsSlice(v, 'studia-web').sessions.both.sessions, trendsSlice(v, 'studia-web').cost_split.last_week.cost]), '[1,4]');

  const pages = renderPages(v);
  const cell = (page, name) => cells(pages[page], 't-split').find((r) => r[0].startsWith(name))?.[1];
  const page = 'trends-desk-skills.html';
  t('DS-2036 AC4 the page shows 5-minute and 1-hour cache writes on their own rows', j(['Cache writes kept 5 minutes', 'Cache writes kept 1 hour'].map((n) => cell('trends-studia-web.html', n))), '["$5.00 1.0M tokens","$0.00 0 tokens"]');
  t('DS-2036 AC5 what has no lifetime or no price reads unknown, never a dollar figure', j(['Cache writes with no lifetime', 'Tokens with no known price'].map((n) => cell(page, n))), '["Unknown 20,000 tokens","Unknown 500 tokens"]');
  t('DS-2036 AC6 the gap is a line of its own, above or below zero', j([cell(page, 'Not explained'), cell('trends-studia-web.html', 'Not explained')]), '["+$3.75","−$1.00"]');
  t('DS-2036 AC6 with the share of tickets covered', cell(page, 'Tickets covered'), '1 of 3 (33%)');
  t('DS-2034 AC5 the split is said to be by merge day', /aria-labelledby="t-split">.*?<\/div>/.exec(pages[page])[0].includes('By merge day.'), true);
  t('DS-2036 AC1, AC2 the page lists the matched and unmatched sessions', j(cells(pages[page], 't-sessions')), j([['Both', '1', '$10.00', '$10.25', '+$0.25'], ['Worker logs only, unmatched', '2', '$9.00', '—', '—'], ['Usage ledger only, unmatched', '1', '—', '$2.00', '—']]));
  t('DS-2036 AC7 the tokens figure says what it counts, on its tile and its chart', j([/data-place="tile-tokens">.*?<\/a>/.exec(pages['index.html'])[0].includes('Input tokens including cache reads'), /aria-labelledby="t-tokens">.*?<\/div>/.exec(pages['trends.html'])[0].includes('input tokens including cache reads'), v.panels.trends.metrics.tokens.title]), '[true,true,"Tokens per ticket"]');
}

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
