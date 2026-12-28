// suite: levers pages (the offline Levers pages rendered from view.json, DS-1069)
// layer: L1
// covers: desk/bin/levers-page.mjs desk/bin/before-levers.mjs desk/bin/levers-view.mjs desk/bin/levers-slices.mjs desk/bin/quota-per-ticket.mjs
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { scratch } from './scratch.mjs';
import { shippedFrom } from './shipped-fixture.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const j = (v) => JSON.stringify(v);
process.env.HOME = scratch('levers-page-home-');
const V = await import('../desk/bin/levers-view.mjs');
const P = await import('../desk/bin/levers-page.mjs');
const { REGISTRY } = await import('../desk/bin/lever-registry.mjs');

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const w = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const count = (s, re) => (s.match(re) ?? []).length;

const DS = 'bigbenjoman__desk-skills';
const REPOS = [
  { slug: DS, gh: 'bigbenjoman/desk-skills', levers: '`preflight`' },
  { slug: 'acme__ai-agents', gh: 'acme/ai-agents', levers: '`none`' },
  { slug: 'acme__studia-web', gh: 'acme/studia-web', levers: null },
];
const config = (gh, levers) => `# desk config

## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`${gh}\` |
${levers == null ? '' : `
## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | ${levers} |
`}`;
const BASELINE = `PHASE 0 BASELINE: bigbenjoman__desk-skills, the 7 day(s) from 2026-11-06T15:23:07.463Z to 2026-11-13T15:23:07.463Z. Read-only: nothing is fetched, reset, checked out or written.

total (red CI counts every failed run in the repo, not only batch branches):
  tickets with work or a merge in the window: 36, accepted (PR merged): 24
  per accepted ticket: 38,881,286 input tokens · 174,824 output tokens · $17.52 API-equivalent, over 24 of 24
  fix tries per accepted ticket: 0.13 (3 made by accepted tickets)
  permission denials by command: 374 in all: cd 36 · grep 31
  levers on: none (114 start(s)) · not recorded (24 start(s))
`;

function machine({ repos = REPOS, files = {}, now }) {
  const base = scratch('levers-page-');
  const configRoot = join(base, 'config');
  const root = join(base, 'autopilot');
  for (const r of repos) {
    w(join(configRoot, 'repos', r.slug, 'config.md'), config(r.gh, r.levers));
    const sup = join(root, r.slug, 'supervisor.json');
    w(sup, '{}\n');
    utimesSync(sup, new Date(now - MIN), new Date(now - MIN));
  }
  w(join(root, DS, 'phase0-baseline-2026-11-13.txt'), BASELINE);
  for (const [p, body] of Object.entries(files)) w(join(root, p), body);
  return { root, configRoot, base, shippedInputs: shippedFrom(files) };
}

// Today: no repo on auto, preflight pinned by hand in desk-skills, nothing evaluated.
const NOW1 = Date.parse('2026-11-13T14:32:00.000Z');
const today = V.buildView({ ...machine({ now: NOW1 }), now: NOW1, tz: 'UTC', generatedAt: NOW1 });

// Six weeks in: every repo on auto, desk recording since 6 Nov, three levers kept, two testing, codex
// waiting on a decision.
const NOW2 = Date.parse('2026-12-29T08:07:00.000Z');
const iso2 = (ms) => new Date(ms).toISOString();
const START = Date.parse('2026-11-06T10:00:00.000Z');
const rows = Array.from({ length: 53 }, (_, i) => ({
  slug: DS, batch: null, key: `DS-${i + 1}`, admitted_at: iso2(START + i * DAY), merged_at: iso2(START + i * DAY + HOUR),
  cost: 17.4 - i * 0.015, cost_complete: true, input: 38_000_000 - i * 80_000, output: 150_000, starts: 4, denials: Math.max(1, 12 - Math.floor(i / 5)), fix_tries: i % 7 === 0 ? 1 : 0,
}));
const ev = (lever, o) => ({
  v: 1, eval_id: `evl_${lever}`, at: iso2(NOW2 - 2 * HOUR), repo: DS, lever, state: o.state, arm_share_7d: 0.5,
  n: { on: o.on, off: o.off }, min_n: o.min ?? 30, max_n: 150,
  mechanism: o.mechanism ?? { metric: 'm', unit: 'ratio', min_benefit: -0.25, est: -0.42, lo90: -0.55, hi90: -0.33, scope: 'repo' },
  cost: { ratio: 0.96, lo90: 0.9, hi90: 1.01, margin: 1.05, usd_per_admitted: { on: 16.8, off: 17.5 } },
  guardrails: o.guardrails ?? [{ name: 'fix_tries_ratio', est: 1.02, lo90: 0.8, hi90: 1.2, margin: 1.25, p_worse: 0.1 }],
  decision: 'hold', reason_code: 'adopt_all_conditions',
});
const evals = [
  ev('preflight', { state: 'adopted', on: 40, off: 38 }), ev('wrappers', { state: 'adopted', on: 41, off: 40 }), ev('memory', { state: 'adopted', on: 36, off: 35 }),
  ev('failure-class', { state: 'trial', on: 19, off: 22, mechanism: { metric: 'm', unit: 'ratio', min_benefit: null, est: -0.1, lo90: -0.4, hi90: 0.2 } }),
  ev('review-reuse', { state: 'trial', on: 11, off: 12, min: 40 }),
];
const log = [
  { v: 1, id: 'l1', at: '2026-11-17T08:00:00.000Z', repo: DS, lever: 'preflight', kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'row_change' },
  { v: 1, id: 'l2', at: '2026-12-09T08:02:00.000Z', repo: DS, lever: 'preflight', kind: 'transition', from: 'trial', to: 'adopted', actor: 'controller', reason_code: 'adopt_all_conditions',
    reason: 'Spend on start-up checks fell 42% across 64 tickets.', eval_id: 'evl_preflight', evidence_file: '/x/levers-evidence/evl_preflight.jsonl', desk_commit_range: 'abc1234..def5678' },
  { v: 1, id: 'l3', at: '2026-12-02T08:04:00.000Z', repo: DS, lever: 'wrappers', kind: 'transition', from: 'trial', to: 'adopted', actor: 'controller', reason_code: 'adopt_all_conditions', eval_id: 'evl_wrappers' },
  { v: 1, id: 'l4', at: '2026-12-20T09:00:00.000Z', repo: DS, lever: 'codex', kind: 'needs_you', actor: 'controller', reason_code: 'own_step_error', reason: 'codex turned off twice' },
];
const autoRepos = REPOS.map((r) => ({ ...r, levers: '`auto`' }));
const sixFiles = { [`${DS}/lever-evals.jsonl`]: jsonl(evals), [`${DS}/levers.jsonl`]: jsonl(log), [`${DS}/levers-evidence/evl_1.jsonl`]: jsonl(rows) };
const six = V.buildView({ ...machine({ repos: autoRepos, now: NOW2, files: sixFiles }), now: NOW2, tz: 'UTC', generatedAt: NOW2 });

// Six weeks in again, with each repo's change log read through `changeLogs`: a settings change before
// the charts' range, a Claude version, a merged PR and a settings change; studia-web's log can't be
// read. Merge time and parking are in the view, for AC9.
const side = (o) => ({ accepted: 0, costed: 0, median_usd: null, audited: 0, p0: null, p1: null, p2: null, ...o });
const LOGS = {
  'desk-skills': [
    { kind: 'config', at: '2026-11-01T09:00:00.000Z', row: '§3b Phase 0 levers', from: ['none'], to: ['auto'], file: '/c/config.md', before: side({}), after: side({}) },
    { kind: 'pr', at: '2026-12-20T10:21:00.000Z', pr: 1509, ticket: 'DS-1021', title: 'A worker stops at start-up when its hooks or sign-in didn’t load', sha: 'abc1234def', paths: ['skills/x.md'],
      before: side({ accepted: 9, costed: 9, median_usd: 15.2 }), after: side({ accepted: 2, costed: 2, median_usd: 9 }) },
    { kind: 'config', at: '2026-12-22T15:20:00.000Z', row: '§3b Phase 0 levers', from: ['preflight'], to: ['auto', 'preflight'], file: '/c/config.md', before: side({ accepted: 3 }), after: side({ accepted: 1 }) },
    ...Array.from({ length: 7 }, (_, i) => ({ kind: 'pr', at: `2026-12-${23 + i}T07:00:00.000Z`, pr: 1600 + i, ticket: `DS-${1100 + i}`, title: `Worker change ${i + 1}`, sha: `f${i}`, paths: ['skills/y.md'], before: side({}), after: side({}) })),
  ],
  'ai-agents': [
    { kind: 'claude', at: '2026-12-10T21:57:00.000Z', from: '2.1.330', to: '2.1.331', ticket: 'AA-1', session: 's',
      before: side({ accepted: 14, costed: 14, median_usd: 15.2, audited: 9, p0: 0, p1: 0.5, p2: 1.25 }), after: side({ accepted: 11, costed: 11, median_usd: 9.8 }) },
  ],
};
const changeLogs = (r) => (r.name === 'studia-web' ? { log: null, error: { file: '/repos/studia-web', line: null, message: 'not a git repository' } } : { log: { window_days: 7, entries: LOGS[r.name] ?? [] }, error: null });
const withLog = V.buildView({ ...machine({ repos: autoRepos, now: NOW2, files: sixFiles }), now: NOW2, tz: 'UTC', generatedAt: NOW2, changeLogs });
withLog.panels.merge_stages = { repos: [
  { name: 'desk-skills', prs: 4, stages: { desk: { n: 4, median: 96, p75: 108 }, merge: { n: 3, median: 5, p75: 9 } } },
  { name: 'ai-agents', prs: 1, stages: { merge: { n: 1, median: 30, p75: 30 } } }] };
withLog.panels.stuck_time = { repos: [{ name: 'desk-skills', weeks: [{ week: '2026-W52', hours: 20, tickets: 5, causes: [{ cause: 'usage', hours: 15, tickets: 2, link: null }] }] }] };

const pToday = P.renderPages(today);
const pSix = P.renderPages(six);
const pLog = P.renderPages(withLog);
const mainOf = (h) => h.split('<main id="page-body" class="pb">')[1]?.split('</main>')[0] ?? '';
const sec = (h, id) => { const i = h.indexOf(`aria-labelledby="${id}"`); return i < 0 ? '' : h.slice(i, h.indexOf('</section>', i)); };

// The page's own script against a stand-in DOM: the elements it reads by id, every data-range button and
// view, a Copy button per data-copy, a window with a location at `hash` and a localStorage holding
// `store`, opened at `now`: the file's fixed NOW2 unless given, so no block reads the real clock (DS-1519).
function run(html, { hash = '', now = NOW2, store = {}, clipboard = true } = {}) {
  const script = html.split('<script>').pop().split('</script>')[0];
  const json = html.split('<script type="application/json" id="levers-view">')[1].split('</script>')[0];
  const build = html.split('<script type="application/json" id="levers-build">')[1].split('</script>')[0];
  const unesc = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const tagAttrs = (re) => Object.fromEntries([...(re.exec(html)?.[0] ?? '').matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], unesc(m[2])]));
  const node = (attrs, extra = {}) => ({ attrs: { ...attrs }, hidden: 'hidden' in attrs, textContent: '', innerHTML: '', className: '', on: {},
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener(k, f) { this.on[k] = f; }, ...extra });
  const el = {
    'levers-view': { textContent: json }, 'levers-build': { textContent: build },
    'age-banner': node(tagAttrs(/<div id="age-banner"[^>]*>/)), stamp: node(tagAttrs(/<span class="stamp[^"]*" id="stamp"[^>]*>/)),
    'age-words': node({}), 'built-at': node({}),
  };
  const views = [...html.matchAll(/<div data-range-view="(\w+)"( hidden)?>/g)].map((m) => node({ 'data-range-view': m[1], ...(m[2] ? { hidden: '' } : {}) }));
  const buttons = [...html.matchAll(/<button type="button" role="radio" data-range="(\w+)" aria-checked="(\w+)">/g)].map((m) => node({ 'data-range': m[1], 'aria-checked': m[2] }));
  const wrote = [];
  let selected = 0;
  const copies = [...html.matchAll(/data-copy="([^"]+)" data-label="([^"]+)"/g)].map((m) => node({ 'data-copy': unesc(m[1]), 'data-label': unesc(m[2]), 'aria-label': unesc(m[2]) }, { textContent: 'Copy', parentNode: { querySelector: () => ({}) } }));
  // The Changes filters: each change's kind and repos, the kind buttons, the repo picker and the empty note.
  const changes = [...html.matchAll(/<details class="ce" id="[^"]*" data-kind="(\w+)" data-repos="([^"]*)"( data-ba)?>/g)].map((m) => node({ 'data-kind': m[1], 'data-repos': unesc(m[2]), ...(m[3] ? { 'data-ba': '' } : {}) }));
  const kinds = [...html.matchAll(/<button type="button" data-pick-kind="(\w*)" aria-pressed="(\w+)">/g)].map((m) => node({ 'data-pick-kind': m[1], 'aria-pressed': m[2] }));
  const one = { '[data-pick-repo]': html.includes('data-pick-repo') ? node({}, { value: '' }) : null, '[data-only-ba]': html.includes('data-only-ba') ? node({}, { checked: false }) : null, '.ch-none': html.includes('ch-none') ? node({ hidden: '' }) : null };
  const all = { '[data-range-view]': views, '[data-range]': buttons, '[data-copy]': copies, '.ce': changes, '[data-pick-kind]': kinds };
  const body = node({});
  const document = { getElementById: (id) => el[id] ?? (html.includes(`<details class="ce" id="${id}"`) ? { tagName: 'DETAILS', parentElement: null } : undefined), body, querySelectorAll: (q) => all[q] ?? [], querySelector: (q) => one[q] ?? null, createRange: () => ({ selectNodeContents() {} }) };
  const saved = { ...store };
  let replaced = null;
  const window = {
    location: { hash, replace(to) { replaced = to; } }, addEventListener() {},
    localStorage: { getItem: (k) => (k in saved ? saved[k] : null), setItem: (k, v) => { saved[k] = String(v); } },
    getSelection: () => ({ removeAllRanges() {}, addRange() { selected += 1; } }),
  };
  const navigator = { clipboard: { writeText: (s) => { wrote.push(s); return clipboard ? Promise.resolve() : Promise.reject(new Error('denied')); } } };
  class FixedDate extends Date { static now() { return now; } }
  vm.runInNewContext(script, { document, window, navigator, Date: FixedDate, JSON, Math, Number, Array, String, RegExp, decodeURIComponent, setInterval: () => 0 });
  return { replaced, views, buttons, copies, changes, kinds, filters: one, saved, wrote, get selected() { return selected; }, age: body.attrs['data-age'], banner: el['age-banner'].innerHTML, words: el['age-words'].textContent, built: el['built-at'].textContent };
}

// AC1: every page is written, each under 300 KB, and none reaches the network.
{
  const names = Object.keys(pLog);
  const levers = six.panels.board.levers.map((l) => `lever-${l.lever}.html`);
  t('AC1 the Overview, levers, trends and changes pages', ['index.html', 'levers.html', 'trends.html', 'changes.html'].every((f) => names.includes(f)), true);
  t('AC1 a page for every lever', levers.length > 5 && levers.every((f) => names.includes(f)), true);
  t('AC1 older changes on changes-<n>.html', names.includes('changes-2.html'), true);
  t('AC1 only those', names.every((f) => P.isPageFile(f)), true);
  const big = Object.entries(pLog).filter(([, h]) => Buffer.byteLength(h) >= 300 * 1024).map(([f]) => f);
  t('AC1 each page under 300 KB', j(big), '[]');
  for (const [f, h] of Object.entries({ ...pLog, 'today/index.html': pToday['index.html'] })) {
    const bad = [/\b(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(h), /\bsrc\s*=/i.test(h), /\bfetch\b|XMLHttpRequest|import\(/.test(h), /<link\b|@import|url\((?!#)/i.test(h), !h.includes("default-src 'none'")];
    if (bad.some(Boolean)) t(`AC1 ${f} reaches the network`, j(bad), '[false,false,false,false,false]');
  }
  t('AC1 checked every page for the network', true, true);
  const dir = scratch('levers-page-out-');
  w(join(dir, 'view.json'), JSON.stringify(withLog));
  w(join(dir, 'lever-gone.html'), 'old');
  w(join(dir, 'changes-99.html'), 'old');
  const r = V.render({ dir });
  t('AC1 render writes every page beside view.json', Object.keys(pLog).every((f) => existsSync(join(dir, f))), true);
  t('AC1 render returns the Overview', r.file, join(dir, 'index.html'));
  t('AC1 render removes a page a lever or week no longer has', `${existsSync(join(dir, 'lever-gone.html'))} ${existsSync(join(dir, 'changes-99.html'))}`, 'false false');
  t('AC1 the Overview written is the one rendered', readFileSync(r.file, 'utf8') === pLog['index.html'], true);
  let msg = '';
  try { V.render({ dir: join(dir, 'none') }); } catch (e) { msg = e.message; }
  t('render: no view.json says to build first', /no view\.json at .*run `levers-view\.mjs build` first/.test(msg), true);
  t('render: nothing else in the folder is a page', readdirSync(dir).filter((f) => f.endsWith('.html')).every((f) => f in pLog), true);
}

// AC2: every page has the Levers header with its build time and the four tabs, its own marked, and no
// app chrome.
{
  const tabOf = { 'index.html': 'Overview', 'levers.html': 'Levers', 'trends.html': 'Trends', 'changes.html': 'Changes', 'changes-2.html': 'Changes', 'lever-preflight.html': 'Levers' };
  for (const [f, want] of Object.entries(tabOf)) {
    const h = pLog[f];
    const nav = h.split('<nav class="utabs" aria-label="Levers pages">')[1]?.split('</nav>')[0] ?? '';
    const tabs = [...nav.matchAll(/<a href="([^"]+)"( class="on" aria-current="page")?>([A-Za-z]+)/g)].map((m) => `${m[3]}${m[2] ? '*' : ''}`);
    t(`AC2 ${f}: the four tabs, ${want} marked`, tabs.join(' '), ['Overview', 'Levers', 'Trends', 'Changes'].map((x) => (x === want ? `${x}*` : x)).join(' '));
    t(`AC2 ${f}: the header with the built time`, /<header class="ph">.*<span class="stamp[^"]*" id="stamp"[^>]*>Built <span id="built-at">08:07<\/span> · <span id="age-words">under a minute ago<\/span>/.test(h), true);
    t(`AC2 ${f}: no title bar, sidebar or status bar`, /<aside|class="(side|sidebar|titlebar|statusbar|app-bar)"/.test(h), false);
  }
  t('AC2 the Overview is headed Levers', pLog['index.html'].includes('<h1>Levers</h1>'), true);
  t('AC2 a lever page is headed with its name under Levers', pLog['lever-preflight.html'].includes('<div class="crumb"><a href="levers.html">Levers</a><span aria-hidden="true">›</span><h1>preflight</h1>'), true);
}

// AC3: the Overview's verdict, four tiles, one chart with at most 5 markers, the last 5 changes and a
// folded How desk decides; never a Needs you tile.
{
  const h = mainOf(pLog['index.html']);
  t('AC3 the verdict first', h.indexOf('<section class="verdict"') >= 0 && h.indexOf('<section class="verdict"') < h.indexOf('<div class="tiles">'), true);
  const tiles = [...h.split('<div class="tiles">')[1].split('<section')[0].matchAll(/<a class="card tile[^"]*" href="trends.html" data-place="tile-\w+"><span class="lb">([^<]+)<\/span>/g)].map((m) => m[1]);
  t('AC3 four tiles: cost, tokens, time and fix tries', j(tiles), j(['Cost per ticket', 'Tokens per ticket', 'Time per ticket', 'Fix tries per ticket']));
  t('AC3 no Needs you tile', /class="card tile[^"]*"[^>]*><span class="lb">Needs you/.test(h), false);
  t('AC3 one cost chart', count(h, /<section class="card chart"/g), 1);
  for (const k of ['days', 'wbr']) {
    const v = h.split(`<div data-range-view="${k}"`)[1].split('<div data-range-view=')[0];
    t(`AC3 at most 5 change markers on the ${k} chart`, count(v, /<g class="mkg/g) <= 5, true);
  }
  t('AC3 the 30-day chart marks changes', count(h.split('<div data-range-view="days"')[1].split('<div data-range-view=')[0], /<g class="mkg/g) > 0, true);
  const lc = sec(h, 'lc');
  t('AC3 the last 5 changes', `${lc.includes('<h2 id="lc">Last 5 changes</h2>')} ${count(lc, /<a class="li" href="changes(-\d+)?\.html#change-/g)}`, 'true 5');
  t('AC3 How desk decides, folded', /<details class="fold" id="how-h"><summary>.*How desk decides/.test(h) && !/<details class="fold" id="how-h" open/.test(h), true);
  t('AC3 and it keeps the rule', h.includes('desk keeps the lever only if those tickets cost less and pass the repo’s Lever time test, and nothing else got worse'), true);
}

// DS-2034 AC6: fix tries well over before levers are a figure, never a problem.
{
  const over = structuredClone(six);
  over.panels.trends.metrics.fixes.callouts.to_date = 1.01;
  const h = mainOf(P.renderPages(over)['index.html']);
  t('DS-2034 AC6 the verdict has no fix tries badge or words', /b-fail|fix tries/i.test(h.split('<section class="verdict"')[1].split('</section>')[0]), false);
  t('DS-2034 AC6 its tile gives the figure, by merge day', h.includes('data-place="tile-fixes"><span class="lb">Fix tries per ticket</span><span class="v">1.01</span><span class="st s-grey"><span class="dot"></span>By merge day</span>'), true);
}

// The Overview's headline, the verdict card's <h2>.
const headlineOf = (view) => mainOf(P.renderPages(view)['index.html']).split('<h2 id="vh">')[1]?.split('</h2>')[0] ?? '';

// One repo's comparison with before levers, as before-levers.mjs compareCost gives it.
const comparison = (o = {}) => ({ repo: 'desk-skills', state: 'ready', follow_days: 7, min: 30, before: { costed: 60 }, since: { costed: 90 }, maturing: null, ratio: 0.96, lo90: 0.9, hi90: 1.02, ...o });

// A breached check is its own sentence after the comparison, and goes ahead of there being none yet.
{
  const headWith = (compared, rows = []) => {
    const v = structuredClone(six);
    v.line = { ...v.line, state: 'working', compared };
    v.panels.guardrails.rows = rows;
    return headlineOf(v);
  };
  const breach = [{ status: 'breached', lever: 'memory', repo: 'desk-skills', name: 'acceptance' }];
  const words = 'In desk-skills, tickets admitted since levers started cost 4% less than before (90% interval: 10% less to 2% more).';
  t('DS-2034 AC3 the headline gives the comparison and its interval', headWith(comparison()), words);
  t('DS-1661 a breached check is its own sentence after it', headWith(comparison(), breach), `${words} The tickets accepted check on memory in desk-skills went over its limit.`);
  t('DS-2034 with no comparison yet, the breached check is the headline', headWith(comparison({ state: 'too_few', ratio: null }), breach), 'The tickets accepted check on memory in desk-skills went over its limit.');
}

// With nothing to name, the verdict never says no ticket merged while the cost tile shows merges.
{
  const headOf = (line, toDate, why = 'no tickets merged') => {
    const v = structuredClone(six);
    v.line = { ...v.line, ...line };
    v.panels.trends.metrics.cost.callouts.to_date = toDate;
    v.panels.trends.metrics.cost.reasons = { ...v.panels.trends.metrics.cost.reasons, to_date: toDate == null ? why : undefined };
    return headlineOf(v);
  };
  const early = { state: 'early', compared: null };
  t('verdict: an early trial with merges is too early to tell', headOf(early, 10), 'Too early to tell.');
  t('verdict: costs that round to those before levers say so', headOf({ state: 'working', compared: comparison({ ratio: 1.004, lo90: 0.9, hi90: 1.1 }) }, 10), 'In desk-skills, tickets admitted since levers started cost about the same as before (90% interval: 10% less to 10% more).');
  t('DS-2034 AC7 a cost 7.8 times what it was gives the number', headOf({ state: 'working', compared: comparison({ ratio: 7.8, lo90: 1.96, hi90: 9.44 }) }, 10), 'In desk-skills, tickets admitted since levers started cost 7.8 times as much as before (90% interval: 96% more to 9.4 times).');
  t('DS-2034 AC4 too few on a side says so, with no percentage', headOf({ ...early, compared: comparison({ state: 'too_few', ratio: null, before: { costed: 12 } }) }, 10), 'In desk-skills, too few tickets have a complete cost to compare with before levers: 12 from before and 90 since, and each side needs 30.');
  t('DS-2034 AC2 tickets not yet followed for 7 days: maturing, with no percentage', headOf({ ...early, compared: comparison({ state: 'maturing', ratio: null }) }, 10), 'In desk-skills, the cost comparison with before levers is maturing: its tickets have not all had 7 days to merge.');
  t('verdict: no merge yet says so', headOf(early, null), 'No ticket has merged since desk started recording, so there is nothing to compare yet.');
  t('verdict: merges with no cost recorded never say no ticket merged', headOf(early, null, 'tickets merged, none with this figure recorded'), 'Tickets have merged, but none has its cost recorded, so there is nothing to compare yet.');
  t('verdict: merges all left out never say no ticket merged', headOf(early, null, 'tickets merged, every one left out of the figures'), 'Tickets have merged, but every one was left out of the cost figures, so there is nothing to compare yet.');
}

// AC5: a lever waiting on Ben is one line on the Overview with the command that decides it; Nothing
// needs you at most once on any page.
{
  const v = mainOf(pSix['index.html']).split('<section class="verdict"')[1].split('</section>')[0];
  const asks = [...v.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
  const item = six.panels.waiting.items.find((i) => i.lever === 'codex');
  t('AC5 one line for codex, with the commands that decide it', j(asks), j([`◆codex in desk-skills needs your decision. Run ${item.choices.map((c) => c.command).join(' or ')} to decide. See codex`]));
  t('AC5 the commands are its choices, never the needs-you listing', [item.choices.length, v.includes(item.command)].join(' '), '2 false');
  t('AC5 linking its lever page\'s decision', v.includes('<a class="lnk" href="lever-codex.html#decide-codex-desk-skills">See codex</a>'), true);
  t('AC5 and a badge saying how many', v.includes('<span class="badge b-needs"><span class="g">◆</span>1 needs you</span>'), true);
  for (const [name, ps] of [['six weeks', pSix], ['change log', pLog], ['today', pToday]]) {
    const many = Object.entries(ps).filter(([, h]) => count(h, /Nothing needs you/g) > 1).map(([f]) => f);
    t(`AC5 ${name}: Nothing needs you at most once on every page`, j(many), '[]');
  }
  t('AC5 with nothing waiting the Overview says so once', count(pToday['index.html'], /Nothing needs you/g), 1);
}

// AC6: the levers table keeps 900px inside a box that scrolls sideways.
{
  const h = pSix['levers.html'];
  t('AC6 the table sits in its box', h.includes('<div class="tbox"><table class="ltable">'), true);
  t('AC6 the table keeps a 900px minimum', /\.ltable\{[^}]*min-width:900px/.test(h), true);
  t('AC6 the box scrolls sideways', /\.tbox\{[^}]*overflow-x:auto/.test(h), true);
  const narrow = h.split('@media (max-width:760px){')[1] ?? '';
  t('AC6 and nothing at a narrow width takes that away', /\.ltable\{[^}]*min-width:(?!900px)|\.tbox\{[^}]*overflow-x:(?!auto)/.test(narrow), false);
  t('AC6 every lever a row', count(h, /<tr[^>]* data-lever="/g), six.panels.board.levers.length);
}

// AC7: each state on board States.
{
  const at = '2026-11-13T08:12:00.000Z';
  const ms = Date.parse(at);
  t('AC7 59 minutes is fresh', P.pageAge(at, ms + 59 * MIN).state, 'fresh');
  t('AC7 just over an hour is stale', P.pageAge(at, ms + HOUR + 1000).state, 'stale');
  t('AC7 three hours, in words', P.pageAge(at, ms + 3 * HOUR).words, '3 hours ago');
  t('AC7 26 hours is still stale', P.pageAge(at, ms + 26 * HOUR).state, 'stale');
  t('AC7 just past 26 hours is out of date', P.pageAge(at, ms + 26 * HOUR + 1000).state, 'old');
  const late = structuredClone(today);
  late.generated_at = at;
  late.repos[0].supervisor = { ...(late.repos[0].supervisor ?? {}), as_of: '2026-11-13T06:40:00.000Z' };
  const lateName = late.repos[0].name;
  for (const f of ['index.html', 'levers.html', 'trends.html', 'changes.html']) {
    const h = P.renderPages(late, { now: ms + 3 * HOUR })[f];
    const b = /<div id="age-banner"[^>]*>(.*?)<\/div>\n<main/.exec(h)?.[1] ?? '';
    t(`AC7 late, ${f}: the banner names the supervisor not heard from`, b.replace(/<[^>]+>/g, ''), `Built 3 hours ago. The supervisor in ${lateName} hasn’t checked in since 06:40, so these numbers may be behind.Press v in desk-q to rebuild it`);
  }
  const lateOpen = run(P.renderPages(late)['index.html'], { now: ms + 3 * HOUR });
  t('AC7 late, opened later: the script says the same', lateOpen.banner.includes(`The supervisor in ${lateName} hasn’t checked in since 06:40`) && lateOpen.age === 'stale', true);
  t('AC7 stale with every supervisor on time names none', run(P.renderPages({ ...today, generated_at: at })['index.html'], { now: ms + 3 * HOUR }).banner.replace(/<[^>]+>/g, '').startsWith('Built 3 hours ago, so these numbers may be behind.'), true);
  const old = P.renderPages({ ...today, generated_at: at }, { now: ms + 30 * HOUR })['index.html'];
  t('AC7 out of date: a critical banner naming the last build', /<div role="alert" class="banner crit">.*These numbers are out of date\. Nothing has rebuilt Levers since Fri 13 Nov, 08:12\./.test(old), true);
  t('AC7 out of date: the stamp reads the day too', old.includes('Built <span id="built-at">Fri 13 Nov, 08:12</span> · <span id="age-words">30 hours ago</span>'), true);
  t('AC7 out of date: the body is marked so', old.includes('<body data-age="old">'), true);
  const opened = run(P.renderPages({ ...today, generated_at: at })['index.html'], { now: ms + 30 * HOUR });
  t('AC7 out of date when opened: the script marks it', `${opened.age} ${opened.words} ${opened.built}`, 'old 30 hours ago Fri 13 Nov, 08:12');
  // A build that failed: the banner names it on every page while the failure is under an hour old.
  const t0 = '2026-11-13T05:55:00.000Z';
  const m0 = Date.parse(t0);
  const built = P.renderPages({ ...today, generated_at: t0 });
  const note = P.failureNote({ at: '2026-11-13T06:57:00.000Z', reason: 'timeout', limit_ms: 120_000, where: 'the build ran out of time after 2 minutes' }, 'UTC');
  for (const f of ['index.html', 'levers.html', 'changes.html']) {
    const marked = P.withFailure(built[f], note, { now: m0 + 95 * MIN });
    const b = /<div id="age-banner"[^>]*>(.*?)<\/div>\n<main/.exec(marked)?.[1].replace(/<[^>]+>/g, '') ?? '';
    t(`AC7 failed, ${f}: the banner names the failure`, b, 'Levers couldn’t update at 06:57: the build ran out of time after 2 minutes. You’re seeing the build from 05:55.Press v in desk-q to try again');
    t(`AC7 failed, ${f}: the rest is the last good build`, marked.replace(/<div id="age-banner"[^]*?<main/, '').replace(/id="levers-build">[^<]*/, '') === built[f].replace(/<div id="age-banner"[^]*?<main/, '').replace(/id="levers-build">[^<]*/, ''), true);
    t(`AC7 failed, ${f}: when opened the script names it too`, run(marked, { now: m0 + 95 * MIN }).banner.includes('Levers couldn’t update at 06:57'), true);
  }
  const marked = P.withFailure(built['index.html'], note, { now: m0 + 95 * MIN });
  t('AC7 failed: a later mark with no failure clears it', P.withFailure(marked, null, { now: m0 }) === built['index.html'], true);
  t('AC7 failed: an hour later it gives way to the age banner', run(marked, { now: m0 + 3 * HOUR }).banner.includes('couldn’t update'), false);
  const broken = P.failureNote({ at: '2026-11-13T06:57:00.000Z', reason: 'error', error: { file: '/x/lever-evals.jsonl', line: 3 }, where: 'studia-web lever-evals.jsonl line 3' }, 'UTC');
  t('AC7 failed: a build that could not read an input names it', run(P.withFailure(built['index.html'], broken, { now: m0 + 95 * MIN }), { now: m0 + 95 * MIN }).banner.includes('it couldn’t read studia-web lever-evals.jsonl line 3.'), true);
  t('fresh: no banner', P.bannerHtml(P.pageAge(at, ms + 2 * MIN), 'x', null, ms + 2 * MIN, [], '08:12'), '');
  // A number desk does not have: the dash and why.
  const tile = /<a class="card tile" href="trends.html" data-place="tile-cost"><span class="lb">Cost per ticket<\/span>(.*?)<\/a>/.exec(pToday['index.html'])?.[1].replace(/<[^>]+>/g, '|').replace(/\|+/g, '|') ?? '';
  t('AC7 missing number: the tile shows the dash and the reason', /^\|—\|(No number yet|Not recorded)\|.+\.\|$/.test(tile), true);
  // Every repo set to none: nothing is tested anywhere.
  const none = V.buildView({ ...machine({ repos: REPOS.map((r) => ({ ...r, levers: '`none`' })), now: NOW1 }), now: NOW1, tz: 'UTC', generatedAt: NOW1 });
  const e = mainOf(P.renderPages(none)['index.html']);
  const names = none.repos.map((r) => r.name);
  const listed = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  t('AC7 empty: three repos, in the view’s order', names.slice().sort().join(), 'ai-agents,desk-skills,studia-web');
  const rows = none.repos.map((r) => r.row_at);
  const h2 = /<h2 id="vh">([^]*?)<\/h2>/.exec(e)?.[1] ?? e.slice(0, 400);
  t('AC7 empty: says nothing is tested, naming the repos, the setting and each row', h2.replace(/<[^>]+>/g, ''), `No lever trial is running in ${listed}: trials start once a repo’s Phase 0 levers row (config §3b) names auto, at ${rows.slice(0, -1).join(', ')} and ${rows.at(-1)}.`);
  t('AC7 empty: each row set as code', count(h2, /<span class="mono">[^<]+config\.md:\d+<\/span>/g), 3);
  t('AC7 empty: and what each row reads', [...e.matchAll(/<li><span>([^<]*)</g)].map((m) => m[1]).join(' | '), names.map((n) => `${n}: its row reads none.`).join(' | '));
  t('AC7 empty: with no merged ticket, the tiles have no number yet', count(e, /<span class="st s-grey">No number yet<\/span><span class="cmp">No data yet\.<\/span>/g), 4);
}

// DS-1493: with no repo on auto, the Overview's tiles and chart read every merged ticket desk has, named
// as not a trial, and it leads with the setting that starts trials.
{
  const at = (d) => `2026-11-${String(d).padStart(2, '0')}T09:00:00.000Z`;
  const tk = (key, d, o) => ({ slug: DS, batch: null, key, admitted_at: at(d), merged_at: at(d + 1), state: 'done', cost: 10, cost_complete: true, input: 21_000_000, output: 100_000,
    location: 'local', tokens: { input: 1, output: 1, cache_read: 0, cache_write: 0 }, starts: 2, denials: 1, fix_tries: 0, start_records: [{ at: at(d) }], ...o });
  const merged = [
    tk('DS-1', 9, { cost: 10 }), tk('DS-2', 10, { cost: 12 }), tk('DS-3', 11, { cost: 14 }),
    // A cloud ticket with its usage captured: counted, but not in cost. Each ticket after it is out of cost and
    // tokens alone.
    tk('DS-4', 11, { location: 'cloud', cost: 0, cost_complete: false, input: 0, tokens: { input: 1_000_000, output: 1, cache_read: 2_000_000, cache_write: 0 } }),
    // A cloud ticket whose usage was never captured.
    tk('DS-5', 11, { location: 'cloud', cost: 0, cost_complete: false, input: 0, tokens: { input: null, output: null, cache_read: null, cache_write: null } }),
    // A local ticket whose cost was not fully read, its fix tries and time still counted.
    tk('DS-6', 11, { cost: 3, cost_complete: false, fix_tries: 3 }),
  ];
  const shippedInputs = (r) => ({ rows: r.slug === DS ? merged : [], admissions: r.slug === DS ? merged.length : 0, admitted: r.slug === DS ? merged.map((x) => ({ key: x.key, at: x.admitted_at })) : [], gaps: [], errors: [] });
  const m = machine({ now: NOW1 });
  const v = V.buildView({ ...m, now: NOW1, tz: 'UTC', generatedAt: NOW1, shippedInputs });
  const h = mainOf(P.renderPages(v)['index.html']);
  const tile = (title) => new RegExp(`<span class="lb">${title}</span><span class="v[^"]*">([^<]*)<`).exec(h)?.[1];
  t('DS-1493 AC1 cost per ticket: the local tickets with their cost', tile('Cost per ticket'), '$12.00');
  t('DS-1493 AC1 tokens per ticket: the captured cloud ticket counted', tile('Tokens per ticket'), '16.5M');
  t('DS-2033 AC8 fix tries per ticket: the ticket with an incomplete cost counted', tile('Fix tries per ticket'), '0.50');
  t('DS-1493 AC1 time per ticket', tile('Time per ticket'), '24.0h');
  t('DS-1493 AC1 the chart draws the days with tickets', count(/<section class="card chart"[^]*?<\/section>/.exec(h)?.[0] ?? '', /<circle [^>]*class="pt"/g) > 0, true);
  t('DS-1493 AC1 named as not a trial, the pinned lever, and what cost and tokens each leave out', /<div class="inote"><svg[^]*?<\/svg><span>([^<]*)<\/span><\/div>/.exec(h)?.[1],
    'Not a trial: these figures are every ticket merged in the last 180 days, with preflight on by hand in desk-skills. Cost per ticket leaves out 3 of 6 tickets: 1 that ran in the cloud with no usage captured; 1 that ran in the cloud, which reports no cost; 1 whose cost desk couldn’t read in full. Tokens per ticket leaves out 2 of 6 tickets: 1 that ran in the cloud with no usage captured; 1 whose runs desk couldn’t read in full.');
  t('DS-2033 AC8 the cost tile says how many it leaves out', /3 tickets since 9 Nov, 3 left out/.test(h), true);
  const names = v.repos.map((r) => r.name);
  const rowAt = { 'desk-skills': `${join(m.configRoot, 'repos', DS, 'config.md')}:11`, 'ai-agents': `${join(m.configRoot, 'repos', 'acme__ai-agents', 'config.md')}:11`, 'studia-web': join(m.configRoot, 'repos', 'acme__studia-web', 'config.md') };
  const at3 = names.map((n) => rowAt[n]);
  t('DS-1493 AC2 the first line names the repos, the setting and the line of each config to change', /<main[^>]*>\s*<section class="verdict"[^>]*>(?:<div class="top">[^]*?<\/div>)?<h2 id="vh">([^]*?)<\/h2>/.exec(P.renderPages(v)['index.html'])?.[1].replace(/<[^>]+>/g, ''),
    `No lever trial is running in ${names.slice(0, -1).join(', ')} and ${names.at(-1)}: trials start once a repo’s Phase 0 levers row (config §3b) names auto, at ${at3.slice(0, -1).join(', ')} and ${at3.at(-1)}.`);
  t('DS-1493 AC2 each repo says what its row reads', [...h.matchAll(/<li><span>([^<]*)<\/span><\/li>/g)].map((x) => x[1]).join(' | '),
    names.map((n) => (n === 'desk-skills' ? 'desk-skills: its row names preflight, so that lever is on for every ticket.'
      : n === 'ai-agents' ? 'ai-agents: its row reads none.' : 'studia-web: it has no Phase 0 levers row.')).join(' | '));
  t('DS-1493 AC2 no more "once a repo is set to auto"', h.includes('set to auto'), false);
  // A problem the verdict names, and a result desk can't read, stay on the start card.
  const card = (view) => /<section class="verdict"[^]*?<\/section>/.exec(mainOf(P.renderPages(view)['index.html']))?.[0] ?? '';
  const breached = card({ ...v, panels: { ...v.panels, guardrails: { ...v.panels.guardrails, rows: [{ status: 'breached', lever: 'preflight', repo: 'desk-skills', name: 'parks' }] } } });
  t('DS-1493 a breached check an earlier trial left: badge, words and the setting on the start card',
    `${breached.includes('A check over its limit')} ${/<p>The [^<]* check on preflight in desk-skills went over its limit\./.test(breached)} ${breached.includes('No lever trial is running')}`, 'true true true');
  const broken = card({ ...v, line: { ...v.line, state: 'broken', error: { file: '/x/lever-evals.jsonl', line: 3 } } });
  t('DS-1493 a result desk can’t read: the start card still leads, naming the file', `${broken.includes('No lever trial is running')} ${broken.includes('lever-evals.jsonl</span> can’t be read')}`, 'true true');
  // Evidence an earlier trial left, with no repo on auto now: the measured tickets, still not a trial.
  const leftover = V.buildView({ ...machine({ now: NOW2, files: sixFiles }), now: NOW2, tz: 'UTC', generatedAt: NOW2, shippedInputs });
  t('DS-1493 evidence on record, no repo on auto: the figures are the measured tickets', `${leftover.panels.trends.measured?.days} ${leftover.panels.trends.metrics.cost.counts.to_date}`, '180 3');
  // A repo on auto reads the same merged tickets, never its evidence; it is no longer said not to be a trial.
  const auto = V.buildView({ ...machine({ repos: autoRepos, now: NOW2, files: sixFiles }), now: NOW2, tz: 'UTC', generatedAt: NOW2, shippedInputs });
  t('DS-2033 AC1 a repo on auto: the same merged tickets, not the evaluations’ evidence', `${auto.panels.trends.measured ?? 'none'} ${j(auto.panels.trends.metrics) === j(leftover.panels.trends.metrics)}`, 'none true');
  // One repo's records can't be read: the page says so and draws the rest.
  const torn = V.buildView({ ...m, now: NOW1, tz: 'UTC', generatedAt: NOW1, shippedInputs: (r) => { if (r.slug !== DS) throw new Error('its queue is torn'); return shippedInputs(r); } });
  t('DS-2033 a repo whose records can’t be read is named, and the others are still drawn', `${torn.panels.trends.errors?.length} ${torn.panels.trends.metrics.cost.counts.to_date}`, '2 3');
}

// DS-2033 AC2: the Trends page's repo control, beside the time range and drawn as it is, opens a page of one
// repo's figures; the machine's own usage figures are only on the page of every repo.
{
  const AI = 'acme__ai-agents';
  const files = { ...sixFiles, [`${AI}/levers-evidence/evl_1.jsonl`]: jsonl(rows.slice(0, 9).map((r, i) => ({ ...r, slug: AI, key: `AI-${i + 1}`, cost: 40 }))) };
  const v = V.buildView({ ...machine({ repos: autoRepos, now: NOW2, files }), now: NOW2, tz: 'UTC', generatedAt: NOW2, changeLogs });
  const pages = P.renderPages(v);
  const control = (h) => /<div class="rng lg"[^>]*>.*?<\/div><nav class="rng lg repos" aria-label="Repo">(.*?)<\/nav>/.exec(h)?.[1] ?? '';
  const links = (h) => [...control(h).matchAll(/<a href="([^"]+)"[^>]*?( aria-current="page")?>([^<]+)<\/a>/g)].map((m) => `${m[3]}>${m[1]}${m[2] ? '*' : ''}`);
  const names = v.repos.map((r) => r.name);
  t('DS-2033 AC2 the control sits beside the time range, every repo first and chosen', j(links(pages['trends.html'])), j(['All repos>trends.html*', ...names.map((n) => `${n}>trends-${n}.html`)]));
  t('DS-2033 AC2 on one repo’s page, that repo is chosen', links(pages['trends-ai-agents.html']).filter((x) => x.endsWith('*')).join(), 'ai-agents>trends-ai-agents.html*');
  const cell = (h, k) => sec(h, `t-${k}`).split('This month</span><span class="cv')[1]?.split('>')[1]?.split('<')[0];
  const ai = pages['trends-ai-agents.html'];
  t('DS-2033 AC2 its charts are its own, named', `${sec(ai, 't-cost').includes('<span class="sub">ai-agents</span>')} ${sec(ai, 't-cost').includes('aria-label="Cost per ticket in ai-agents: ')} ${sec(ai, 't-cost').includes('Before levers</span><span class="cv muted">—')}`, 'true true true');
  t('DS-2033 AC2 a month with none of its merges shows no figure, where every repo’s shows one', `${cell(ai, 'cost')} ${/^\$/.test(cell(pages['trends.html'], 'cost'))}`, '— true');
  t('DS-2033 AC2 its charts mark no other repo’s change', `${/Worker change/.test(mainOf(ai))} ${/Worker change/.test(mainOf(pages['trends-desk-skills.html']))}`, 'false true');
  const cards = (h) => ['t-idle', 't-hold', 't-person', 't-allow', 't-qtrend', 't-qticket', 't-qcal', 't-qout'].filter((id) => sec(h, id));
  t('DS-2033 AC2 the calibration and the use not explained are the machine’s, so only on every repo’s page', j([cards(pages['trends.html']).length, cards(ai)]), j([8, ['t-idle', 't-hold', 't-person', 't-allow', 't-qtrend', 't-qticket']]));
  t('DS-2033 AC2 the idle hours are its row alone', j([...sec(ai, 't-idle').matchAll(/<th scope="row">([^<]+)</g)].map((m) => m[1])), '["ai-agents"]');
  t('DS-2033 AC2 each section under the charts names it', count(mainOf(ai), /<span class="sub">ai-agents alone[.,]/g), 4);
  const r = run(ai, { store: { 'desk-levers-range': 'wbr' } });
  t('DS-2033 the time range kept from another page is the one a repo’s page opens on', r.views.every((x) => x.hidden === (x.attrs['data-range-view'] !== 'wbr')), true);
  const dir = scratch('levers-page-repos-');
  w(join(dir, 'view.json'), JSON.stringify(v));
  w(join(dir, 'trends-gone.html'), 'old');
  V.render({ dir });
  t('DS-2033 a repo no longer set up loses its page', `${existsSync(join(dir, 'trends-gone.html'))} ${existsSync(join(dir, 'trends-ai-agents.html'))}`, 'false true');
  const alone = V.buildView({ ...machine({ repos: [autoRepos[0]], now: NOW2, files: sixFiles }), now: NOW2, tz: 'UTC', generatedAt: NOW2 });
  t('DS-2033 with one repo set up there is nothing to pick', control(P.renderPages(alone)['trends.html']), '');
}

// AC8: an old anchor lands on the page that now holds it.
{
  const h = pSix['index.html'];
  t('AC8 #lev-h goes to the levers page', run(h, { hash: '#lev-h' }).replaced, 'levers.html');
  t('AC8 #tr-h goes to trends', run(h, { hash: '#tr-h' }).replaced, 'trends.html');
  t('AC8 #ch-h goes to changes', run(h, { hash: '#ch-h' }).replaced, 'changes.html');
  t('AC8 a change goes to changes', run(h, { hash: '#change-x' }).replaced, 'changes.html');
  t('AC8 a decision goes to its lever’s page', run(h, { hash: '#decide-codex-desk-skills' }).replaced, 'lever-codex.html#decide-codex-desk-skills');
  t('AC8 a hyphenated lever’s decision too', run(h, { hash: '#decide-review-reuse-desk-skills' }).replaced, 'lever-review-reuse.html#decide-review-reuse-desk-skills');
  t('AC8 #how-h stays on the Overview', run(h, { hash: '#how-h' }).replaced, null);
  t('AC8 no hash stays', run(h).replaced, null);
  t('AC8 the levers page does not redirect', run(pSix['levers.html'], { hash: '#lev-h' }).replaced, null);
}

// A week of 400 changes takes several Changes pages, each under 300 KB and linked by the pager,
// and a link to one change opens the page that holds it, wherever a later build has moved it.
{
  const pr = (i) => ({ kind: 'pr', at: iso2(NOW2 - (i + 1) * 20 * MIN), pr: 3000 + i, ticket: `DS-${3000 + i}`, title: `fix: change ${i} of a busy week, with a title that fills its row in plain words`, sha: `${i}`.padStart(40, 'a'), paths: ['skills/x.md'],
    before: side({ accepted: 180, costed: 180, median_usd: 15.2, audited: 9, p0: 0 }), after: side({ accepted: 170, costed: 170, median_usd: 9.8, audited: 9, p0: 0 }) });
  const build = (entries) => P.renderPages(V.buildView({ ...machine({ now: NOW2 }), now: NOW2, tz: 'UTC', generatedAt: NOW2,
    changeLogs: (r) => ({ log: { window_days: 7, entries: r.slug === DS ? entries : [] }, error: null }) }));
  const pages = build(Array.from({ length: 400 }, (_, i) => pr(i)));
  const files = Object.keys(pages).filter((f) => f.startsWith('changes'));
  const kb = files.map((f) => Math.round(Buffer.byteLength(pages[f]) / 1024));
  const idsOn = (h) => [...h.matchAll(/<details class="ce" id="(change-[^"]+)"/g)].map((m) => m[1]);
  t(`DS-1201 AC1 400 changes in a week: every Changes page is under 300 KB (${j(kb)})`, kb.every((n) => n < 300), true);
  t('DS-1201 AC2 the week takes more than one page, with every change on just one', `${files.length > 1} ${files.flatMap((f) => idsOn(pages[f])).length} ${new Set(files.flatMap((f) => idsOn(pages[f]))).size}`, 'true 400 400');
  t('DS-1201 AC2 each page’s pager links the next, and the last links none', j(files.map((f) => /<a class="btn out sm" href="([^"]+)">Older<\/a>/.exec(pages[f])?.[1] ?? null)), j([...files.slice(1), null]));
  // Where a link ends: each page's own script followed until one stays.
  const land = (set, link) => {
    let at = link;
    for (let hops = 0; hops < 5; hops += 1) {
      const [file, hash] = at.split('#');
      const to = run(set[file], { hash: hash ? `#${hash}` : '' }).replaced;
      if (!to) return at;
      at = to;
    }
    return `${link} never settles`;
  };
  const wrong = files.flatMap((f) => idsOn(pages[f]).filter((id) => land(pages, `index.html#${id}`) !== `${f}#${id}`));
  t('DS-1201 AC3 a link to any change, the latest or the last, opens the page that holds it', wrong.length, 0);
  // The last change of page 1 is on page 2 once newer changes land: a link kept from before still finds it.
  const moved = idsOn(pages['changes.html']).at(-1);
  const newer = build([...Array.from({ length: 19 }, (_, i) => ({ ...pr(400 + i), at: iso2(NOW2 - (i + 1) * MIN) })), ...Array.from({ length: 400 }, (_, i) => pr(i))]);
  t('DS-1201 AC3 a link kept from before the change moved to page 2 opens page 2', `${idsOn(newer['changes-2.html']).includes(moved)} ${land(newer, `changes.html#${moved}`) === `changes-2.html#${moved}`}`, 'true true');
  t('DS-1201 AC3 a link to a change no page holds opens Changes', land(newer, 'changes-2.html#change-gone'), 'changes.html');
}

// AC9: merge time and parking are on no levers page.
{
  const on = Object.entries(pLog).filter(([, h]) => /Merge time by stage|Time parked by cause|Learned review bar|Merge time and parking/.test(h)).map(([f]) => f);
  t('AC9 merge time, parking and the learned bar on no page', j(on), '[]');
}

// AC10: every chart follows one range control, Last 30 days by default, and the choice is kept.
for (const f of ['index.html', 'trends.html']) {
  const h = pSix[f];
  t(`AC10 ${f}: the two ranges, Last 30 days chosen`, [...h.matchAll(/data-range="(\w+)" aria-checked="(\w+)">([^<]+)</g)].slice(0, 2).map((m) => `${m[1]}:${m[2]}:${m[3]}`).join(' '), 'days:true:Last 30 days wbr:false:6 weeks · 12 months');
  t(`AC10 ${f}: each chart drawn in both ranges, the 6 weeks · 12 months hidden`, count(h, /<div data-range-view="days">/g) > 0 && count(h, /<div data-range-view="days">/g) === count(h, /<div data-range-view="wbr" hidden>/g), true);
  const r = run(h, { now: NOW2 });
  const wbr = r.buttons.find((b) => b.attrs['data-range'] === 'wbr');
  wbr.on.click();
  t(`AC10 ${f}: picking 6 weeks · 12 months redraws every chart in it`, r.views.every((v) => v.hidden === (v.attrs['data-range-view'] !== 'wbr')), true);
  t(`AC10 ${f}: and marks it`, r.buttons.map((b) => b.attrs['aria-checked']).join(), r.buttons.map((b) => String(b.attrs['data-range'] === 'wbr')).join());
  t(`AC10 ${f}: the choice is kept`, r.saved['desk-levers-range'], 'wbr');
  const again = run(h, { now: NOW2, store: r.saved });
  t(`AC10 ${f}: the next visit opens on it`, again.views.every((v) => v.hidden === (v.attrs['data-range-view'] !== 'wbr')), true);
}

// AC11: weeks and months before desk's data starts are drawn empty and labelled, never 0.
{
  const first = six.panels.trends.first_recorded;
  const label = `no data before ${P.dayLabel(first)}`;
  for (const f of ['index.html', 'trends.html']) {
    const wbr = pSix[f].split('<div data-range-view="wbr" hidden>')[1].split('<div data-range-view=')[0];
    t(`AC11 ${f}: the months before ${P.dayLabel(first)} are labelled ${label}`, wbr.includes(`class="tl tnote">${label}</text>`), true);
    t(`AC11 ${f}: and hatched`, /<rect [^>]*fill="url\(#hatch-[^"]+-wbr\)" class="hatch">/.test(wbr), true);
  }
  const cost = six.panels.trends.metrics.cost.monthly.find((p) => p.value == null);
  t('AC11 a month before the data is null with that reason, not 0', `${cost.value} ${cost.reason}`, `null ${label}`);
}

// AC12: Time per ticket is a tile beside cost and tokens, and the second chart on Trends.
{
  t('AC12 the Time per ticket tile', /<span class="lb">Tokens per ticket<\/span>.*?<\/a><a class="card tile[^"]*" href="trends.html" data-place="tile-time"><span class="lb">Time per ticket<\/span>/.test(pSix['index.html']), true);
  const cards = [...pSix['trends.html'].matchAll(/<h3 id="t-(\w+)">/g)].map((m) => m[1]);
  t('AC12 time is the second chart on Trends', cards.slice(0, 2).join(), 'cost,time');
  t('AC12 with its own measure', pSix['trends.html'].includes('<span class="sub end">median, first start to merge</span>'), true);
}

// A lever page's Mode section, and each of its rows as `<repo>: <badge> | <effect>`.
const modeOf = (page) => page.split('aria-labelledby="md"')[1]?.split('</section>')[0] ?? '';
const modes = (page) => [...modeOf(page).matchAll(/<tr data-mode="([^"]+)"><th scope="row">[^<]+<\/th><td><span class="badge [^"]+">([^<]+)<\/span><\/td><td>([^<]*)</g)].map((m) => `${m[1]}: ${m[2]} | ${m[3]}`);
const badges = (page) => modes(page).map((m) => m.split(' | ')[0]);

// The mode is what admission does with the next ticket, whatever the latest evaluation last read.
{
  const at = (h) => iso2(NOW2 - h * HOUR);
  const event = (lever, h, o) => ({ v: 1, id: `${lever}-${h}`, at: at(h), repo: DS, lever, actor: 'ben', reason_code: 'ben_override', ...o });
  const modeWith = (lever, { levers = '`auto`', evaluated = null, events = [], frozen = false } = {}) => {
    const files = { [`${DS}/levers.jsonl`]: jsonl(events), ...(evaluated ? { [`${DS}/lever-evals.jsonl`]: jsonl([ev(lever, { state: evaluated, on: 5, off: 5 })]) } : {}), ...(frozen ? { 'levers.freeze': '{}\n' } : {}) };
    const page = P.renderPages(V.buildView({ ...machine({ repos: [{ slug: DS, gh: 'bigbenjoman/desk-skills', levers }], now: NOW2, files }), now: NOW2, tz: 'UTC', generatedAt: NOW2 }))[`lever-${lever}.html`];
    return { row: modes(page)[0], h2: /<h2 id="vh">([^<]*)</.exec(page)[1], crumb: page.split('<h1>')[1].split('</div>')[0].replace(/<[^>]+>/g, '|') };
  };
  const row = (lever, o) => modeWith(lever, o).row;
  const kept = (lever) => event(lever, 90, { kind: 'transition', from: 'trial', to: 'adopted', actor: 'controller', reason_code: 'adopt_all_conditions' });
  t('mode: set by hand to a value reads on, with the value', row('preflight', { evaluated: 'overridden', events: [event('preflight', 30, { kind: 'override', from: 'trial', to: 'overridden', value: 'fingerprint' })] }), 'desk-skills: On by hand · fingerprint | On for new tickets, because it was set by hand.');
  t('mode: set by hand to its baseline reads off', row('preflight', { evaluated: 'overridden', events: [event('preflight', 30, { kind: 'override', from: 'trial', to: 'overridden', value: 'config' })] }), 'desk-skills: Off · 28 Dec | It was set by hand to config.');
  t('mode: turned off by hand since the evaluation reads off at once', row('wrappers', { evaluated: 'adopted', events: [kept('wrappers'), event('wrappers', 1, { kind: 'override', from: 'adopted', to: 'off', value: 'off' })] }), 'desk-skills: Off · 29 Dec | It was set by hand.');
  t('mode: named by the row after it was evaluated reads on by hand', row('wrappers', { levers: '`auto` `wrappers`', evaluated: 'reverted' }), 'desk-skills: On by hand | On for new tickets, because the levers row names it.');
  t('mode: evaluated once, then left out of a row with no auto, reads off', row('wrappers', { levers: '`preflight`', evaluated: 'trial' }), 'desk-skills: Off | The levers row does not name it.');
  const fresh = modeWith('wrappers');
  t('mode: on trial before its first evaluation reads as being tested, in the heading too', `${fresh.row} ${/Being tested/.test(fresh.crumb)} ${/never tested/.test(fresh.crumb)}`, 'desk-skills: Being tested | On for some new tickets and off for the rest, drawn at random. true false');
  t('mode: a freeze stops a trial', row('wrappers', { evaluated: 'trial', frozen: true }), 'desk-skills: Off · trials frozen | Trials are frozen on this computer, so no new ticket draws it.');
  t('mode: a freeze leaves a kept lever on', row('wrappers', { events: [kept('wrappers')], frozen: true })?.split(' | ')[0], 'desk-skills: Kept');
  const hold = (id) => event('wrappers', 2, { kind: 'needs_you', actor: 'controller', reason_code: 'held_for_harm', state_id: id });
  t('mode: a trial held for harm reads off', row('wrappers', { evaluated: 'trial', events: [hold(null)] }), 'desk-skills: Off · held for harm | A check crossed its limit, so no new ticket gets it until you decide.');
  t('mode: a kept lever held for harm reads off', row('wrappers', { evaluated: 'adopted', events: [kept('wrappers'), hold('wrappers-90')] })?.split(' | ')[0], 'desk-skills: Off · held for harm');
  t('mode: a log that can’t be read is not called off', row('wrappers', { events: ['x'] }), 'desk-skills: Couldn’t read | levers.jsonl line 1 can’t be read, so desk can’t say which mode it is in.');
  t('mode: a worker model waits for the codex trial', row('worker-model', { levers: '`auto` `trial:worker-model` `trial:codex`' })?.split(' | ')[0], 'desk-skills: Off · waiting for codex');
  t('mode: a worker model with its every arm stopped for harm reads off', row('worker-model', { levers: '`auto` `trial:worker-model=sonnet`', evaluated: 'trial', events: [event('worker-model', 3, { kind: 'arm_stop', actor: 'controller', arm: 'sonnet', state_id: null })] }),
    'desk-skills: Off · on config | Every ticket runs on config: sonnet is stopped for harm until you clear it.');
  t('mode: a worker model no ticket here can run on reads off', /^desk-skills: Off · on config \| Every ticket runs on config: waiting on the bench/.test(row('worker-model', { levers: '`auto` `trial:worker-model=opencode-go/kimi-k3.1-pro`', evaluated: 'trial' })), true);
  const byHand = (lever, value) => [event(lever, 30, { kind: 'override', from: 'trial', to: 'overridden', value })];
  t('mode: a lever set by hand that only local workers can take says so', row('handoff-threshold', { levers: '`auto` |\n| Worker location | `local` | `cloud local=25%`', events: byHand('handoff-threshold', '30') }), 'desk-skills: On by hand · 30 | On for new tickets, because it was set by hand. Local share only.');
  t('mode: a lever banded to small tickets says so', row('effort', { events: byHand('effort', 'low') }), 'desk-skills: On by hand · low | On for new tickets, because it was set by hand. Only tickets sized XS or S.');
  // The heading's sentence is the evaluation's only while the mode is still the one it read.
  t('mode: a lever turned off by hand is no longer headed as kept', modeWith('wrappers', { evaluated: 'adopted', events: [kept('wrappers'), event('wrappers', 1, { kind: 'override', from: 'adopted', to: 'off', value: 'off' })] }).h2, 'Off in desk-skills.');
  t('mode: a lever the row names is no longer headed as a test', modeWith('wrappers', { levers: '`auto` `wrappers`', evaluated: 'trial' }).h2, 'On by hand in desk-skills.');
  t('mode: a lever still on trial keeps its test’s heading', modeWith('wrappers', { evaluated: 'trial' }).h2, 'Too early to tell: 5 of 30 merged tickets on the smaller side so far.');
}

// A lever waiting on Ben: its page has the decision, each choice with its command and a Copy button.
// An on/off lever, so its choices are Keep it off and Test it again (effort has arms, not off).
const NOW3 = Date.parse('2026-11-26T15:18:00.000Z');
const TL = 'review-reuse';
const TL_STEP = 'undraft.mjs';
const tripState = ({ evalAt = '2026-11-26T03:00:00.000Z', evalState = 'trial', reverts = [] } = {}) => {
  const m = machine({ repos: [{ slug: DS, gh: 'bigbenjoman/desk-skills', levers: '`auto`' }, { slug: 'acme__ai-agents', gh: 'acme/ai-agents', levers: null }], now: NOW3 });
  const file = join(m.root, DS, 'logs', 'DS-1012.log');
  const error = `${TL_STEP} exited 3: desk-env tree-status: fatal: not a git repository (or any of the parent directories): .git`;
  const at = '2026-11-26T05:30:07.208Z';
  const base = { v: 1, repo: DS, lever: TL };
  w(join(m.root, DS, 'lever-evals.jsonl'), jsonl([{ ...ev(TL, { state: evalState, on: 0, off: 0, min: 40 }), at: evalAt }, { ...ev('codex', { state: 'trial', on: 2, off: 2, min: 40 }), at: evalAt }]));
  w(join(m.root, DS, 'levers.jsonl'), jsonl([
    { ...base, id: 'f1', at: '2026-11-20T08:00:00.000Z', kind: 'transition', from: 'off', to: 'trial', actor: 'controller', reason_code: 'row_change' },
    ...reverts,
    { ...base, id: 'f2', at, kind: 'trip', from: 'trial', to: reverts.length ? 'frozen' : 'reverted', actor: 'trip', reason_code: 'own_step_error', trip: 'own-step-error', ticket: 'DS-1012',
      reason: `own-step-error on DS-1012: ${error} (${file}:94)`, evidence_file: file, evidence_line: 94, error },
    { ...base, id: 'f3', at, kind: 'needs_you', actor: 'trip', reason_code: reverts.length ? 'frozen_second_revert' : 'own_step_error', ticket: 'DS-1012', evidence_file: file, evidence_line: 94,
      reason: `${TL} was reverted in desk-skills: its own step failed on DS-1012: ${error}` },
  ]));
  return V.buildView({ ...m, now: NOW3, tz: 'UTC', generatedAt: NOW3 });
};
{
  const h = P.renderPages(tripState())[`lever-${TL}.html`];
  const p = h.split(`<section class="decide" id="decide-${TL}-desk-skills"`)[1]?.split('</section>')[0] ?? '';
  t('decision: on the lever’s page, headed with the question', p.includes(`<h3 id="decide-${TL}-desk-skills-h">desk turned ${TL} off in desk-skills. Keep it off, or test it again?</h3>`), true);
  t('decision: names the ticket, the step and the exit code', p.includes(`On DS-1012 a worker ran a command that included <span class="key">${TL_STEP}</span>, and the command exited 3.`), true);
  const cards = [...p.matchAll(/<div class="choice" data-choice="([^"]+)"><div class="stack4"><span class="choice-h">([^<]+)<\/span>.*?<code class="mono cmd">([^<]+)<\/code><button type="button" class="btn out xs copy" data-copy="([^"]+)"/g)].map((m) => `${m[1]}|${m[2]}|${m[3]}|${m[4]}`);
  t('decision: Keep it off and Test it again, each with its command and a Copy button', j(cards), j([`off|Keep it off|levers decide desk-skills ${TL} off|levers decide desk-skills ${TL} off`, `trial|Test it again|levers decide desk-skills ${TL} trial|levers decide desk-skills ${TL} trial`]));
  t('decision: testing again says one more revert keeps it off', p.includes('Starts a new test at 0 of 40 tickets. This is the first time desk turned it off. If desk turns it off again, it stays off until you turn it back on.'), true);
  t('decision: what holds until you choose', p.includes(`Until you choose, ${TL} stays off. Run either command in a terminal, and this page updates on the next build.`), true);
  const both = run(h, { now: NOW3 });
  both.copies[1].on.click();
  await new Promise((r) => setImmediate(r));
  t('copy: the pressed command goes to the clipboard', j(both.wrote), j([`levers decide desk-skills ${TL} trial`]));
  t('copy: that button reads Copied, the other Copy', j(both.copies.map((b) => `${b.textContent}|${b.attrs['aria-label']}`)), j(['Copy|Copy the keep-it-off command', 'Copied|Copied']));
  const refused = run(h, { now: NOW3, clipboard: false });
  refused.copies[0].on.click();
  await new Promise((r) => setImmediate(r));
  t('copy: a refused copy selects the command', `${refused.selected}|${refused.copies[0].textContent}`, '1|Copy');
  const twice = P.renderPages(tripState({ reverts: [{ v: 1, repo: DS, lever: TL, id: 'r0', at: '2026-11-22T08:00:00.000Z', kind: 'trip', from: 'trial', to: 'reverted', actor: 'trip', reason_code: 'own_step_error' },
    { v: 1, repo: DS, lever: TL, id: 'r1', at: '2026-11-23T08:00:00.000Z', kind: 'override', from: 'reverted', to: 'trial', actor: 'ben', reason_code: 'ben_override' }] }))[`lever-${TL}.html`];
  t('decision: frozen after a second revert says so', twice.includes('desk has turned it off 2 times. If desk turns it off again, it stays off until you turn it back on.'), true);
  t('DS-1883 AC1 a lever desk turned off reads Off with its day', badges(h).some((b) => /^desk-skills: Off · \d+ \w+$/.test(b)), true);
  t('DS-1883 the mode comes before the measured results, and holds no cost', `${h.indexOf('id="md"') < h.indexOf('id="mr"')} ${/\$/.test(modeOf(h))}`, 'true false');
  const never = pSix['lever-codex.html'];
  t('decision: an item with no revert behind it asks without saying desk turned it off', never.includes('codex in desk-skills needs your decision.') && !never.includes('If desk turns it off again'), true);
}

// DS-1327: the Off row shows the day the lever went off, never the day of the evaluation that read it later.
{
  const NOW4 = Date.parse('2026-12-02T15:18:00.000Z');
  const m = machine({ repos: [{ slug: DS, gh: 'bigbenjoman/desk-skills', levers: '`auto`' }, { slug: 'acme__ai-agents', gh: 'acme/ai-agents', levers: null }], now: NOW4 });
  const evalAt = '2026-12-02T03:00:00.000Z';
  w(join(m.root, DS, 'lever-evals.jsonl'), jsonl([{ ...ev('memory', { state: 'reverted', on: 20, off: 23 }), at: evalAt }, { ...ev('preflight', { state: 'reverted', on: 20, off: 23 }), at: evalAt }]));
  // memory's revert is on the log; preflight's is not recorded at all.
  w(join(m.root, DS, 'levers.jsonl'), jsonl([
    { v: 1, repo: DS, lever: 'memory', id: 'm1', at: '2026-11-23T09:00:00.000Z', kind: 'transition', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds' },
    // Kept off by hand on the 28th, then that undone on the 30th: the undo restores the revert of the 23rd.
    { v: 1, repo: DS, lever: 'memory', id: 'm2', at: '2026-11-28T09:00:00.000Z', kind: 'override', from: 'reverted', to: 'off', value: 'off', actor: 'ben', reason_code: 'ben_override' },
    { v: 1, repo: DS, lever: 'memory', id: 'm3', at: '2026-11-30T09:00:00.000Z', kind: 'override', from: 'overridden', to: 'reverted', actor: 'ben', reason_code: 'ben_undo', restores: { id: 'm1', at: '2026-11-23T09:00:00.000Z' } },
  ]));
  const view = V.buildView({ ...m, now: NOW4, tz: 'UTC', generatedAt: NOW4 });
  const cell = (lever) => view.panels.board.levers.find((l) => l.lever === lever).cells.find((c) => c.repo === 'desk-skills');
  t('DS-1327 AC4 a lever off since 23 Nov carries that turn-off time, not the evaluation day', cell('memory').turned_off_at, '2026-11-23T09:00:00.000Z');
  t('DS-1327 AC5 a lever with no recorded turn-off carries none', cell('preflight').turned_off_at, undefined);
  const html = P.renderPages(view, { now: NOW4 })['levers.html'] ?? '';
  const badge = (lever) => (html.split(`data-lever="${lever}"`)[1] ?? html.split(`>${lever}<`)[1] ?? '').split('</tr>')[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  t('DS-1327 AC4 the row reads Off · 23 Nov', /Off · 23 Nov/.test(badge('memory')), true);
  t('DS-1327 AC5 a row with no turn-off time shows no date', /Off · \d/.test(badge('preflight')), false);
}

// Text from the view is escaped, and the head cannot close its script element.
{
  const evil = structuredClone(six);
  evil.repos[0].name = '</script><img onerror=x>';
  evil.panels.waiting.items.find((i) => i.lever === 'codex').repo = '</script><img onerror=x>';
  const h = P.renderPages(evil)['index.html'];
  t('escaped in the markup', h.includes('&lt;/script&gt;&lt;img onerror=x&gt;'), true);
  t('escaped in the inline JSON', h.includes('\\u003c/script>\\u003cimg'), true);
  t('the head the page carries reads back', P.pageView(h).supervisors[0].repo, '</script><img onerror=x>');
}

// The arm tables a lever reports, on that lever's own page: questions by arm, handoffs by threshold and
// models against the baseline; and the old single page's anchors for them land there (AC8).
const secOf = sec;
const rowIn = (sec, a) => sec.split(`<th scope="row">${a}</th>`)[1]?.split('</tr>')[0] ?? '';
const cellsN = (...xs) => xs.map((x) => `<td class="n">${x}</td>`).join('');
const withEval = (row) => V.buildView({ ...machine({ repos: autoRepos, now: NOW2, files: { [`${DS}/lever-evals.jsonl`]: jsonl([...evals, row]) } }), now: NOW2, tz: 'UTC', generatedAt: NOW2 });
{
  const arm = (o) => ({ tickets: 30, asks: 31, steps: { raise: { tokens_per_ticket: 410, usd_per_ticket: 0.41, tickets: 30 }, present: { tokens_per_ticket: 0, usd_per_ticket: 0, tickets: 30 }, act: { tokens_per_ticket: 600, usd_per_ticket: 0.6, tickets: 28 } },
    pushes_per_ticket: 0, digests_per_ticket: 1, defaulted_share: 0.25, median_latency_s: 5400, ...o });
  const asked = withEval({ ...ev('question-handling', { state: 'trial', on: 30, off: 30 }), ask_report: { batched: arm({}), 'one-at-a-time': arm({ pushes_per_ticket: 1, digests_per_ticket: 0, defaulted_share: 0, median_latency_s: 600 }) } });
  t('asks: the view carries each repo\'s latest per-arm ask report', j((asked.panels.asks?.repos ?? []).map((r) => [r.name, r.lever, Object.keys(r.arms)])), j([['desk-skills', 'question-handling', ['batched', 'one-at-a-time']]]));
  const pages = P.renderPages(asked);
  const sec = secOf(pages['lever-question-handling.html'], 'asks-h');
  t('asks: the question-handling page has a row per arm, dollars and tokens per ticket by step', rowIn(sec, 'batched').includes(cellsN('$0.41 (410)', '$0.00 (0)', '$0.60 (600)')), true);
  t('asks: pushes and digests per ticket, the share defaulted and the median to an answer', [rowIn(sec, 'batched').includes(cellsN('0', '1', '25%', '1.5h')), rowIn(sec, 'one-at-a-time').includes(cellsN('1', '0', '0%', '10m'))].join(' '), 'true true');
  t('asks: no other lever page has the table', Object.entries(pages).filter(([f, h]) => f !== 'lever-question-handling.html' && h.includes('id="asks-h"')).length, 0);
  t('AC8 an old #asks-h link lands on the lever page that holds it', run(pages['index.html'], { hash: '#asks-h' }).replaced, 'lever-question-handling.html#asks-h');
  t('asks: with no ask report, no lever page has the table', Object.values(pSix).some((h) => h.includes('id="asks-h"')), false);
  t('AC8 with no ask report, an old #asks-h link goes to the levers page', run(pSix['index.html'], { hash: '#asks-h' }).replaced, 'levers.html');
}
{
  const report = { config: { tickets: 30, usd_per_ticket: 4, handoffs_per_ticket: 2 }, 20: { tickets: 30, usd_per_ticket: 3, handoffs_per_ticket: 3.5 },
    30: { tickets: 30, usd_per_ticket: 3.6, handoffs_per_ticket: 2.5 }, 45: { tickets: 30, usd_per_ticket: 4.4, handoffs_per_ticket: 1 } };
  const built = withEval({ ...ev('handoff-threshold', { state: 'trial', on: 30, off: 30 }), handoff_report: report });
  const pages = P.renderPages(built);
  const sec = secOf(pages['lever-handoff-threshold.html'], 'handoffs-h');
  t('handoffs: the baseline first, then each value', [...sec.matchAll(/<th scope="row">([^<]+)<\/th>/g)].map((m) => m[1]).join(','), 'config (baseline),20%,30%,45%');
  t('handoffs: tickets, dollars per ticket, against the baseline, and handoffs per ticket',
    [rowIn(sec, 'config (baseline)').includes(cellsN('30', '$4.00', '—', '2')), rowIn(sec, '20%').includes(cellsN('30', '$3.00', '−25%', '3.5')), rowIn(sec, '45%').includes(cellsN('30', '$4.40', '+10%', '1'))].join(' '), 'true true true');
  t('AC8 an old #handoffs-h link lands on the handoff-threshold page', run(pages['index.html'], { hash: '#handoffs-h' }).replaced, 'lever-handoff-threshold.html#handoffs-h');
}
// DS-1437 AC7: the start-text lever's page shows desk text bytes loaded per start for each arm.
{
  const report = { config: { tickets: 30, starts: 90, bytes_per_start: 60000 }, diet: { tickets: 30, starts: 84, bytes_per_start: 45000 } };
  const built = withEval({ ...ev('start-text', { state: 'trial', on: 30, off: 30 }), start_text_report: report });
  t('DS-1437 AC7 the view carries each repo\'s latest per-arm start-text report, with its baseline', j((built.panels.start_text?.repos ?? []).map((r) => [r.name, r.lever, r.baseline, Object.keys(r.arms)])), j([['desk-skills', 'start-text', 'config', ['config', 'diet']]]));
  const pages = P.renderPages(built);
  const sec = secOf(pages['lever-start-text.html'], 'start-text-h');
  t('DS-1437 AC7 the baseline first, then diet', [...sec.matchAll(/<th scope="row">([^<]+)<\/th>/g)].map((m) => m[1]).join(','), 'config (baseline),diet');
  t('DS-1437 AC7 each arm\'s tickets, starts, bytes per start and change against the baseline',
    [rowIn(sec, 'config (baseline)').includes(cellsN('30', '90', '60,000', '—')), rowIn(sec, 'diet').includes(cellsN('30', '84', '45,000', '−25%'))].join(' '), 'true true');
  t('DS-1437 AC7 no other lever page has the table', Object.entries(pages).filter(([f, h]) => f !== 'lever-start-text.html' && h.includes('id="start-text-h"')).length, 0);
}
{
  // A lever with no minimum saving registered says it cannot be adopted, tested here or not.
  const line = 'No minimum saving is set for this lever, so it can’t be adopted until one is.';
  const unset = Object.values(REGISTRY).filter((l) => l.mechanism.minimum == null).map((l) => `lever-${l.name}.html`).sort();
  const saying = (pages) => Object.entries(pages).filter(([f, h]) => f.startsWith('lever-') && mainOf(h).includes(line)).map(([f]) => f).sort();
  t('DS-2060 AC6 each lever with no minimum says so on its page, and no other does', [saying(pSix).join(' ') === unset.join(' '), saying(pToday).join(' ') === unset.join(' '), unset.includes('lever-failure-class.html'), unset.includes('lever-memory.html')].join(' '), 'true true true false');
}
{
  const time = { ratio: 1.4, lo90: 0.98, hi90: 1.9, hours: { on: 8.4, off: 6 }, n: { on: 34, off: 33 }, scope: 'repo' };
  const noteOf = (o) => /<span class="lb">Time per ticket<\/span>[^]*?<span class="note">([^<]*)<\/span>/.exec(P.renderPages(withEval({ ...ev('failure-class', { state: 'trial', on: 34, off: 33 }), time: { ...time, ...o } }))['lever-failure-class.html'])?.[1];
  t('DS-2060 AC2 on the balanced test a lever\'s time says whether it is likely too slow, and on the current one nothing more',
    j([{ margin: 1.25, test: 'balanced', p_slower: 0.93 }, { margin: 1.25, test: 'balanced', p_slower: 0.4 }, { margin: 1.05 }].map(noteOf)),
    j(['40% slower with it on · likely over 25% slower', '40% slower with it on · not shown to be over 25% slower', '40% slower with it on']));
}
{
  const row = { ...ev('failure-class', { state: 'adopted', on: 34, off: 33 }), time: { ratio: 1.4, lo90: 1.1, hi90: 1.9, hours: { on: 8.4, off: 6 }, n: { on: 34, off: 33 }, scope: 'repo' } };
  const sees = (ratio) => P.renderPages(withEval({ ...row, cost: { ...row.cost, ratio } }))['levers.html'];
  t('DS-2034 AC7 the Levers table gives a lever\'s cost as a number from twice what it was', [sees(2.3).includes('2.3 times the cost and 40% slower with it on.'), sees(0.9).includes('10% cheaper and 40% slower with it on.'), sees(1).includes('. 40% slower with it on.')].join(' '), 'true true true');
}
{
  // DS-1453 AC10: each check shows its sequential statistic against its boundary.
  const built = withEval(ev('failure-class', { state: 'trial', on: 34, off: 33, guardrails: [
    { name: 'ci-reds', est: 1.6, lo90: 1.1, hi90: 2.4, margin: 1.25, p_worse: 0.9, sprt: { rule: 'sprt', statistic: 3.41, boundary: 4.09, crossed: false } },
    { name: 'acceptance', est: -0.3, lo90: -0.45, hi90: -0.15, margin: -0.15, p_worse: 0.97, sprt: { rule: 'sprt', statistic: 4.5, boundary: 4.09, crossed: true } },
    { name: 'non-convergence-XS', kind: 'sequential', status: 'ok', est: null, margin: 1.4, sprt: { rule: 'count', statistic: 1, boundary: 2, crossed: false } },
    { name: 'review-p0-p1', status: 'not_applicable', est: null, margin: 1.25 },
    { name: 'redo', est: 1.1, lo90: 0.9, hi90: 1.3, margin: 1.25, p_worse: 0.3, sprt: { rule: 'sprt', statistic: 2.1, boundary: 3.4, crossed: false } },
  ] }));
  const sec = secOf(P.renderPages(built)['lever-failure-class.html'], 'ck');
  const rowOf = (name) => sec.split('<tr>').find((r) => r.includes(name)) ?? '';
  t('AC10 the checks table has a column for the test against its boundary', sec.includes('<th scope="col" class="n">Test, against its boundary</th>'), true);
  t('AC10 a check shows its statistic of its boundary', rowOf('Failed CI').includes('<td class="n">3.41 of 4.09</td>'), true);
  t('AC10 the new signals are named for what they count', [rowOf('Non-converged tickets, band XS') !== '', rowOf('Stage 7 redos per ticket').includes('<td class="n">2.10 of 3.40</td>')].join(' '), 'true true');
  t('AC10 a check whose test crossed reads breached', [rowOf('accepted').includes('<td class="n">4.50 of 4.09</td>'), rowOf('accepted').includes('Over the limit')].join(' '), 'true true');
  t('AC10 a band\'s count rule reads in tickets', rowOf('band XS').includes('<td class="n">1 of 2 tickets</td>'), true);
  t('AC10 a check that does not apply has no test and says so', [rowOf('Serious review').includes('<td class="n">—</td>'), rowOf('Serious review').includes('Not applicable')].join(' '), 'true true');
}
{
  // DS-1438 AC10: the rereview-seats lever on trial shows its shadow-miss count against the stop boundary.
  const built = withEval(ev('rereview-seats', { state: 'trial', on: 20, off: 20, guardrails: [
    { name: 'shadow-misses', kind: 'sequential', status: 'ok', est: 0.125, confirmed: 8, missed: 1, margin: 0.2, sprt: { rule: 'binomial', statistic: 0.41, boundary: 2.94, crossed: false } },
  ] }));
  const sec = secOf(P.renderPages(built)['lever-rereview-seats.html'], 'ck');
  const row = sec.split('<tr>').find((r) => r.includes('Confirmed findings missed')) ?? '';
  t('DS-1438 AC10 the shadow-miss row shows the misses of the confirmed findings, and its test against the boundary',
    [row.includes('<td class="n">1 of 8 (13%)</td>'), row.includes('<td class="n">0.41 of 2.94</td>')].join(' '), 'true true');
}
{
  const report = { config: { tickets: 40, usd_per_ticket: 10 }, sonnet:{ tickets: 40, usd_per_ticket: 6, decision: 'hold', reason: 'blind audits are due and not yet recorded' },
    haiku: { tickets: 40, usd_per_ticket: 12, decision: 'revert', reason: 'acceptance dropped past its margin' } };
  const built = withEval({ ...ev('worker-model', { state: 'trial', on: 40, off: 40 }), value_report: report });
  const pages = P.renderPages(built);
  const sec = secOf(pages['lever-worker-model.html'], 'values-h');
  t('values: the baseline first, then each model', [...sec.matchAll(/<th scope="row">([^<]+)<\/th>/g)].map((m) => m[1]).join(','), 'config (baseline),sonnet,haiku');
  t('values: each model\'s tickets, dollars per ticket and the change against the baseline',
    [rowIn(sec, 'config (baseline)').includes(cellsN('40', '$10.00', '—')), rowIn(sec, 'sonnet').includes(cellsN('40', '$6.00', '−40%')), rowIn(sec, 'haiku').includes(cellsN('40', '$12.00', '+20%'))].join(' '), 'true true true');
  t('values: and its own decision, the reason beside it', [rowIn(sec, 'sonnet').includes('title="blind audits are due and not yet recorded">Still testing</span>'), rowIn(sec, 'haiku').includes('>Turn it off</span>'), rowIn(sec, 'config (baseline)').includes('</span>')].join(' '), 'true true false');
}
{
  // DS-1551 AC5: the text-model lever's page shows each arm's Stage 7 dollars per ticket and redo rate.
  const report = { config: { tickets: 40, usd_per_ticket: 2, redos_per_ticket: 0.1 }, sonnet: { tickets: 40, usd_per_ticket: 1, redos_per_ticket: 0.15, decision: 'hold', reason: 'too few' } };
  const page = P.renderPages(withEval({ ...ev('text-model', { state: 'trial', on: 40, off: 40 }), value_report: report }))['lever-text-model.html'];
  const sec = secOf(page, 'values-h');
  t('DS-1551 AC5 each arm\'s Stage 7 dollars and redos per ticket', [sec.includes('Stage 7 $ per ticket'), sec.includes('Redos per ticket'), rowIn(sec, 'config (baseline)').includes(cellsN('40', '$2.00', '—', '0.1')), rowIn(sec, 'sonnet').includes(cellsN('40', '$1.00', '−50%', '0.15')), rowIn(sec, 'sonnet').includes('>Still testing</span>')].join(' '), 'true true true true true');
}

// DS-1084: a pair trial's item names no one lever, so each of its levers' pages draws its two choices,
// and the Overview's line gives both commands and links the first lever's panel.
{
  const KEY = 'codex+review-reuse';
  const paired = structuredClone(six);
  paired.panels.waiting.items = [{ kind: 'lever', repo: 'desk-skills', lever: null, pair: KEY, levers: ['codex', 'review-reuse'], text: 'The trial of codex with review-reuse together was ended. Leave the pair ended, or test it again?',
    command: 'needs-you list desk-skills', choices: ['off', 'trial'].map((choice) => ({ choice, command: `levers decide desk-skills ${KEY} ${choice}` })) }];
  const pages = P.renderPages(paired);
  const cardsOn = (f, lever) => {
    const p = pages[f].split(`<section class="decide" id="decide-${lever}-desk-skills"`)[1]?.split('</section>')[0] ?? '';
    return [...p.matchAll(/<div class="choice" data-choice="([^"]+)"><div class="stack4"><span class="choice-h">([^<]+)<\/span><span class="choice-d">([^<]+)<\/span>.*?<code class="mono cmd">([^<]+)<\/code>/g)].map((m) => `${m[1]}|${m[2]}|${m[3]}|${m[4]}`);
  };
  const want = j([`off|Leave it ended|Codex and review-reuse stay on, each alone, in desk-skills.|levers decide desk-skills ${KEY} off`,
    `trial|Test it again|Starts a new trial of codex and review-reuse together in desk-skills.|levers decide desk-skills ${KEY} trial`]);
  t('DS-1084 the codex page shows the pair\'s two choices, each with its command', j(cardsOn('lever-codex.html', 'codex-review-reuse')), want);
  t('DS-1084 the review-reuse page shows them too', j(cardsOn('lever-review-reuse.html', 'codex-review-reuse')), want);
  const ask = mainOf(pages['index.html']).split('<ul class="asks">')[1]?.split('</ul>')[0] ?? '';
  t('DS-1084 AC5 the Overview line gives both commands', [ask.includes(`<code class="mono">levers decide desk-skills ${KEY} off</code> or <code class="mono">levers decide desk-skills ${KEY} trial</code>`), ask.includes('needs-you list')].join(' '), 'true false');
  t('DS-1084 AC5 and links the pair\'s decision on the codex page', ask.includes('href="lever-codex.html#decide-codex-review-reuse-desk-skills"'), true);
  // DS-2035 AC3: beside each lever's own card the pair keeps its own, each linked to its own panel.
  const own = ['codex', 'review-reuse'].map((lever) => ({ kind: 'lever', repo: 'desk-skills', lever, text: `${lever} asks`, command: 'needs-you list desk-skills', choices: [{ choice: 'off', command: `levers decide desk-skills ${lever} off` }] }));
  paired.panels.waiting.items.push(...own);
  const all = P.renderPages(paired);
  const links = [...mainOf(all['index.html']).split('<ul class="asks">')[1].split('</ul>')[0].matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  t('DS-2035 AC3 a pair and its two levers are three cards', j(links), j(['lever-codex.html#decide-codex-review-reuse-desk-skills', 'lever-codex.html#decide-codex-desk-skills', 'lever-review-reuse.html#decide-review-reuse-desk-skills']));
  t('DS-2035 AC3 and each link lands on one panel', links.every((l) => { const [f, id] = l.split('#'); return count(all[f], new RegExp(`id="${id}"`, 'g')) === 1; }), true);
}
// DS-2035 AC2: a stopped arm's choice reads as clearing it, not as a value to set the lever to.
t('DS-2035 AC2 a clear choice says what it does', j(P.choiceWords('worker-model', { repo: 'desk-skills', baseline: 'config' }, 'clear sonnet')),
  j({ title: 'Clear sonnet', does: 'New tickets in desk-skills can run on sonnet again, its checks counted from now. Any other stopped arm stays stopped.' }));
// Triage's model picks a repo's lanes, so its choices never say every ticket runs on it.
t('triage-model’s choices are about lanes', j(['config', 'sonnet'].map((c) => P.choiceWords('triage-model', { repo: 'desk-skills', baseline: 'config' }, c))),
  j([{ title: 'Keep it on config', does: 'Lanes are picked on the usual model in desk-skills. You can set it again whenever you like.' },
    { title: 'Set it to sonnet', does: 'Lanes in desk-skills are picked on sonnet again, its comparisons counted afresh.' }]));

// Show more hides only its own summary once open, never a nested fold's.
{
  const css = pSix['index.html'].split('<style>')[1]?.split('</style>')[0] ?? '';
  t('an open Show more hides only its own summary', [css.includes('.more[open]>summary{display:none}'), /\.more\[open\]\s+summary/.test(css)].join(' '), 'true false');
}

// DS-1038: a model lever's page lists each model the bench ran, its £ per accepted task, pass rate and
// blind score, and an endpoint value with no passing row reads as waiting on the bench.
{
  const go = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'opencode-go-responses.json'), 'utf8'));
  const EP = `opencode-go/${go.good.model}`;
  const file = join(process.env.HOME, 'usage', 'bench-results.jsonl');
  const arm = (a, model, x) => ({ arm: a, model, vendor: model.includes('/') ? 'opencode-go' : 'claude', accepted: 3, rejected: 1, failed: 0, pass_rate: 0.75, gbp_per_task: 2, per_task: '£2.00', score: 4.25, score_n: 4, ...x });
  w(file, jsonl([{ at: '2026-11-20T10:00:00Z', report: '/bench/one/report.md', plans: '/bench/one/plans.json', baseline: 'opus',
    arms: [arm('opus', 'opus', {}), arm('go-kimi', EP, { accepted: 2, rejected: 2, pass_rate: 0.5, gbp_per_task: null, per_task: 'not measured: no accepted run recorded its use in weekly points', score: null, score_n: 0 })] }]));
  const reg = { 'worker-model': { model: 'worker', values: ['config', 'sonnet', EP], baseline: 'config' } };
  const panel = V.benchPanel(file, Date.parse('2026-11-21T00:00:00Z'), reg);
  t('DS-1038 AC5 the view carries each report\'s arms with their figures', j(panel.reports.map((r) => r.arms.map((a) => [a.model, a.gbp_per_task, a.pass_rate, a.score]))), j([[['opus', 2, 0.75, 4.25], [EP, null, 0.5, null]]]));
  t('DS-1038 AC1 an endpoint value with no passing row waits on the bench, naming why', j(panel.waiting.map((x) => [x.lever, x.value, x.kind, /^waiting on the bench: its £ per accepted task reads not measured/.test(x.why)])), j([['worker-model', EP, 'bench', true]]));
  // The registry as it ships: its first endpoint value waits on the bench while no bench report has run it.
  const shipped = V.benchPanel(join(process.env.HOME, 'usage', 'no-results.jsonl'), Date.parse('2026-11-21T00:00:00Z'));
  t('DS-1200 AC7 the registry\'s endpoint value is listed as waiting on the bench until its row passes',
    j(shipped.waiting.map((x) => [x.lever, x.value, x.kind, x.why])), j([['worker-model', 'opencode-go/kimi-k3.1-pro', 'bench', 'waiting on the bench: no bench report has run opencode-go/kimi-k3.1-pro']]));
  const pages = P.renderPages({ ...six, panels: { ...six.panels, bench: panel } });
  const sec = secOf(pages['lever-worker-model.html'], 'bench-h');
  const rowOf = (a) => sec.split(`<th scope="row">${a}</th>`)[1]?.split('</tr>')[0] ?? '';
  t('DS-1038 AC5 the worker-model page lists each model, the baseline arm named', [...sec.matchAll(/<th scope="row">([^<]+)<\/th>/g)].map((m) => m[1]).join(','), `opus (baseline),${EP},${EP}`);
  t('DS-1038 AC5 each model\'s £ per accepted task, pass rate and blind score', [rowOf('opus (baseline)').includes('<td class="n">£2.00</td><td class="n">75% (3 of 4)</td><td class="n">4.25 (4 scored)</td>'),
    rowOf(EP).includes('<td class="n"><span class="muted" title="not measured: no accepted run recorded its use in weekly points">—</span></td><td class="n">50% (2 of 4)</td><td class="n">—</td>')].join(' '), 'true true');
  t('DS-1038 AC1 the page says the endpoint model is not drawn while it waits on the bench', /Not drawn on live tickets.*waiting on the bench: its £ per accepted task reads not measured/s.test(sec), true);
  // A line written before two arms on Claude got a baseline: the view chooses opus, and the page names it.
  const two = join(process.env.HOME, 'usage', 'bench-two-claude.jsonl');
  w(two, jsonl([{ at: '2026-12-03T10:00:00Z', report: '/bench/two/report.md', plans: '/bench/one/plans.json', baseline: null, baseline_why: 'it has 2 arms on Claude (opus, pack-4b), so no one baseline arm',
    arms: [arm('opus', 'opus', {}), arm('pack-4b', 'opus', {}), arm('go-kimi', EP, {})] }]));
  const twoPanel = V.benchPanel(two, Date.parse('2026-12-04T00:00:00Z'), reg);
  t('DS-1343 the view names the chosen baseline arm of two on Claude, and why', j(twoPanel.reports.map((r) => [r.baseline, r.baseline_why])),
    j([['opus', 'it has 2 arms on Claude (opus, pack-4b) and no --baseline-arm, so the one named opus']]));
  const twoPage = P.renderPages({ ...six, panels: { ...six.panels, bench: twoPanel } })['lever-worker-model.html'];
  t('DS-1343 the worker-model page names the baseline arm where it said there was none',
    [twoPage.includes('Bench report 2026-12-03 judges endpoint models against opus: it has 2 arms on Claude (opus, pack-4b) and no --baseline-arm, so the one named opus.</p>'), twoPage.includes('has no baseline arm')].join(' '), 'true false');
  t('DS-1038 a lever that picks no model has no bench section', pages['lever-codex.html'].includes('bench-h"'), false);
  t('DS-1038 with no bench report and nothing waiting, the page has no bench section', P.renderPages({ ...six, panels: { ...six.panels, bench: { reports: [], waiting: [] } } })['lever-worker-model.html'].includes('bench-h"'), false);
}

// DS-702 AC7: the Changes page's repo filter, as board 6 draws it, beside the kind and before-and-after ones.
{
  const page = P.renderPages({ ...withLog, panels: { ...withLog.panels, change_log: { ...withLog.panels.change_log, entries: [
    { kind: 'pr', at: '2026-12-27T10:21:00.000Z', day: '2026-12-27', repo: 'desk-skills', pr: 1, title: 'one' },
    { kind: 'pr', at: '2026-12-27T11:21:00.000Z', day: '2026-12-27', repo: 'ai-agents', pr: 2, title: 'two' },
    { kind: 'claude', at: '2026-12-27T12:21:00.000Z', day: '2026-12-27', repo: 'ai-agents', from: '2.1.1', to: '2.1.2' }] } } })['changes.html'];
  const options = [...page.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map((m) => m[2]);
  t('DS-702 AC7 the repo filter lists All repos, then each repo with a change', j(options.slice(0, 3)), j(['All repos', 'ai-agents', 'desk-skills']));
  const r = run(page, { now: NOW2 });
  const shown = () => r.changes.filter((c) => !c.hidden);
  const repo = r.filters['[data-pick-repo]'];
  repo.value = 'ai-agents';
  repo.on.change();
  t('DS-702 AC7 picking a repo shows only its changes and those to every repo', shown().every((c) => ['', 'ai-agents'].includes(c.getAttribute('data-repos'))) && shown().some((c) => c.getAttribute('data-repos') === 'ai-agents'), true);
  t('DS-702 AC7 and hides the other repo’s', r.changes.some((c) => c.hidden && c.getAttribute('data-repos') === 'desk-skills'), true);
  r.kinds.find((b) => b.getAttribute('data-pick-kind') === 'claude').on.click();
  t('DS-702 AC7 the kind filter narrows it further', shown().length > 0 && shown().every((c) => c.getAttribute('data-kind') === 'claude'), true);
  repo.value = '';
  repo.on.change();
  t('DS-702 AC7 All repos shows every change of the kind picked again', shown().length, r.changes.filter((c) => c.getAttribute('data-kind') === 'claude').length);
}

// DS-1451 AC5: the codex lever on trial shows its two own checks, each with on against off and its limit.
{
  const codexEval = ev('codex', { state: 'trial', on: 12, off: 13, min: 40, guardrails: [
    { name: 'codex-p0-p1', est: 0.9, lo90: 0.6, hi90: 1.3, margin: 0.8, p_worse: 0.3 },
    { name: 'codex-unique-share', est: 1.1, lo90: 0.8, hi90: 1.4, margin: 0.8, p_worse: 0.05 },
  ] });
  const files = { ...sixFiles, [`${DS}/lever-evals.jsonl`]: jsonl([...evals, codexEval]) };
  const v = V.buildView({ ...machine({ repos: autoRepos, now: NOW2, files }), now: NOW2, tz: 'UTC', generatedAt: NOW2 });
  const checks = P.renderPages(v)['lever-codex.html'].split('id="ck"')[1]?.split('</section>')[0] ?? '';
  const row = (label) => checks.split('<tr>').find((r) => r.includes(label))?.replace(/<[^>]+>/g, '|').split('|').filter((x) => x.trim()).slice(0, 3).join(' / ') ?? null;
  t('DS-1451 AC5 confirmed P0 and P1 findings per Codex run: on against off, and the limit', row('Confirmed P0 and P1 findings per Codex run'), 'Confirmed P0 and P1 findings per Codex run / 10% fewer / 20% fewer');
  t('DS-1451 AC5 the Codex seat\'s unique share: on against off, and the limit', row('Share of findings only Codex raised'), 'Share of findings only Codex raised / 10% more / 20% fewer');
  t('DS-1451 neither is read as the shared review findings check', checks.includes('Serious review findings per ticket'), false);
}

{
  // The hold-hours cards on the local Trends page, and their absence from a render meant for sharing.
  const H = await import('../desk/bin/hold-hours.mjs');
  const at = (h) => iso2(NOW2 - h * HOUR);
  const figures = H.holdFigures({
    repos: [{ slug: DS, name: 'desk-skills', tickets: [{ key: 'DS-1', added_at: at(60), merged_at: at(5) }, { key: 'DS-2', added_at: at(60), merged_at: at(5) }],
      asks: [{ key: 'DS-1', since: at(40), raised_at: at(40), presented: [], answered: { by: 'person', at: at(39.5) } }], answered: [] }],
    intervals: () => [{ key: 'DS-1', cause: 'usage: pacing', start: at(50), end: at(48) }, { key: 'DS-2', cause: 'usage: escalation', start: at(30), end: at(29) }],
    lines: [{ repo: DS, ticket: 'DS-0', ended_at: at(50), allowance: { codex: [{ name: 'c1', seven_day: 10, at: at(50) }] } },
      { repo: DS, ticket: 'DS-1', ended_at: at(20), allowance: { codex: [{ name: 'c1', seven_day: 16, at: at(20) }] } }],
    now: NOW2,
  });
  const held = { ...six, panels: { ...six.panels, hold_hours: { state: 'ok', ...figures } } };
  const local = P.renderPages(held)['trends.html'];
  const card = (id) => sec(local, id);
  t('DS-1447 AC1 the hold-hours card draws each cause', ['Usage pacing</th><td class="n">2.0h</td><td class="n">1</td><td class="n">1.0h</td>', 'Escalation waiting on usage</th><td class="n">1.0h</td>'].every((s) => card('t-hold').includes(s)), true);
  t('DS-1447 AC1 it names the ticket held longest and why', card('t-hold').includes('Held longest: DS-1 (desk-skills) 2.0h, Usage pacing 2.0h'), true);
  t('DS-1447 AC4 a cause with no holds draws no data, never 0', card('t-hold').includes('Login usage limit</th><td colspan="3"><span class="muted">No data</span><span class="note"> · no shipped ticket held by it in the window</span>'), true);
  t('DS-1447 AC2 your minutes per park, and no data for escapes', [card('t-person').includes('Park</th><td class="n">30 min</td>'), card('t-person').includes('Escape</th><td colspan="3"><span class="muted">No data</span>')].join(' '), 'true true');
  t('DS-1447 AC3 Codex allowance per shipped ticket, OpenCode Go no data', [card('t-allow').includes('Codex</th><td class="n">6.0 points</td>'), card('t-allow').includes('OpenCode Go</th><td colspan="3"><span class="muted">No data</span>')].join(' '), 'true true');
  t('DS-1447 no spend figure on any of the cards', ['t-hold', 't-person', 't-allow'].map((id) => /\$\d/.test(card(id))).join(' '), 'false false false');
  // AC5: the cards reach a page only through renderPages or the Trends slice, and only the local Levers
  // writers call those, so a render meant for sharing beyond this computer has to be added here and leave them out.
  const bin = fileURLToPath(new URL('../desk/bin/', import.meta.url));
  const renders = readdirSync(bin, { recursive: true }).filter((f) => /\.mjs$/.test(f))
    .filter((f) => /\b(?:renderPages|trendsSlice|writeSlices)\(/.test(readFileSync(join(bin, f), 'utf8'))).sort();
  t('DS-1447 AC5 only the local Levers writers render the pages that carry the cards', j(renders), j(['levers-page.mjs', 'levers-refresh.mjs', 'levers-slices.mjs', 'levers-view.mjs']));
}

{
  // The idle-with-work table on the local Trends page.
  const weeks = [{ week: '2026-12-07', idle_hours: null, counted_hours: 0, reason: 'no pass ran in it' }, { week: '2026-12-14', idle_hours: 0, counted_hours: 168 }, { week: '2026-12-21', idle_hours: 40.5, counted_hours: 60, so_far: true }];
  const page = (repos) => sec(P.renderPages({ ...six, panels: { ...six.panels, idle_work: { state: 'ok', repos } } })['trends.html'], 't-idle');
  const card = page([{ name: 'web', weeks }]);
  t('DS-1818 AC1 a column a week, the one in progress so far', [...card.matchAll(/<th scope="col"[^>]*>([^<]*)/g)].map((m) => m[1]).join(' | '), 'Repo | 7 Dec | 14 Dec | 21 Dec, so far');
  t('DS-1818 AC1 AC3 a week with no pass draws no data, a week with none idle 0, each beside the hours counted',
    card.includes('web</th><td class="n"><span class="muted">No data</span></td><td class="n">0.0h<br><span class="note">of 168h</span></td><td class="n">41h<br><span class="note">of 60h</span></td>'), true);
  t('DS-1818 with no repo set up the table says so', page([]).includes('no repo is set up for desk'), true);
}

{
  // The usage-limit cards on the local Trends page, and their absence from any render meant for sharing.
  const Q = await import('../desk/bin/quota-per-ticket.mjs');
  const HR = 3_600_000, M = 'claude-opus-test', A = 'a@example.com', T0 = NOW2 - 30 * HR;
  const r = (u) => ({ seven_day: { utilization: u / 100, resetsAt: Math.floor((NOW2 + 72 * HR) / 1000) } });
  const out = (units) => ({ [M]: { input: 0, output: units * 20_000, cache_read: 0, cache_write: 0 } });
  const readings = [[10, 12], [12, 15], [15, 19], [19, 24]].map(([a, b], i) => ({ repo: DS, ticket: `R-${i}`, account: A, started_at: iso2(T0 + i * HR), ended_at: iso2(T0 + (i + 1) * HR), windows: { start: r(a), end: r(b) }, tokens: null }));
  const requests = [2, 3, 4, 5].map((u, i) => ({ at: T0 + i * HR + HR / 2, account: A, mode: 'headless', model: M, tokens: out(u)[M] }));
  const quota = Q.quotaFigures({
    lines: [...readings, { repo: DS, ticket: 'DS-1', account: A, models: out(4), tokens: out(4)[M], escalated: true }],
    requests, weights: { logins: { bench: { fitted_at: '2026-12-01', models: { [M]: { input: null, output: 50, cache_read: 1, cache_write: 10 } } } } },
    shipped: [{ slug: DS, repo: 'desk-skills', key: 'DS-1', merged_at: iso2(NOW2 - 2 * HR), band: 'M', cloud: false }, { slug: DS, repo: 'desk-skills', key: 'DS-2', merged_at: iso2(NOW2 - HR), band: 'S', cloud: true }], now: NOW2,
  });
  const withQuota = { ...six, panels: { ...six.panels, quota: { state: 'ok', ...quota, note: null } } };
  const local = P.renderPages(withQuota)['trends.html'];
  const card = (id) => sec(local, id);
  t('DS-1446 AC1 a shipped ticket\'s weekly points with their interval', card('t-qticket').includes('DS-1 (desk-skills)</th><td class="n">M</td><td class="n">4.0 <span class="note">('), true);
  t('DS-1446 AC1 an uncalibrated 5-hour window draws no data, never 0', card('t-qticket').includes('<span class="muted">No data</span><span class="note"> · not enough data</span>'), true);
  t('DS-1446 AC7 a cloud ticket without captured usage reads incomplete', card('t-qticket').includes('DS-2 (desk-skills)</th><td colspan="4"><span class="muted">No data</span><span class="note"> · incomplete'), true);
  t('DS-1446 AC3 the calibration states spans, readings, interval and the lower-bound flag', card('t-qcal').includes(`${A}, Headless, Weekly</th><td class="n">4</td><td class="n">5</td><td class="n">1 <span class="note">(`), true);
  t('DS-1446 AC3 interactive with no spans: not enough data', card('t-qcal').includes(`${A}, Interactive, Weekly</th><td colspan="4"><span class="muted">No data</span><span class="note"> · not enough data</span>`), true);
  t('DS-1446 AC6 the trend shows raw and standardised side by side', card('t-qtrend').includes('<th scope="col" class="n">Raw</th><th scope="col" class="n">Standardised</th>'), true);
  t('DS-2034 AC5 its weeks are said to be merge weeks', card('t-qtrend').includes('By merge day.'), true);
  t('DS-1446 AC4 each day\'s rise, its local use and the outside or cloud share', [...card('t-qout').matchAll(/<td class="n">(\d+)%<\/td>/g)].map((m) => m[1]).join(' '), '0');
  t('DS-1446 no spend figure on any of the cards', ['t-qtrend', 't-qticket', 't-qcal', 't-qout'].map((id) => /\$\d/.test(card(id))).join(' '), 'false false false false');
  const empty = P.renderPages({ ...six, panels: { ...six.panels, quota: { state: 'empty', ...Q.quotaFigures({ lines: [], requests: [], weights: {}, shipped: [], now: NOW2 }), note: Q.NO_WEIGHTS } } })['trends.html'];
  t('DS-1446 with nothing recorded each card says why', [sec(empty, 't-qtrend').includes('No data'), sec(empty, 't-qcal').includes('No data'), empty.includes(Q.NO_WEIGHTS)].join(' '), 'true true true');
  // AC8: the cards reach a page only through the Levers view's quota panel, which only the local Levers
  // writers render (DS-1447 AC5 above), and nothing but the Levers view reads the module or its files: so
  // a render meant for sharing beyond this computer, and desk-ui's usage view among them, carries none of them.
  const root = fileURLToPath(new URL('../', import.meta.url));
  // desk-ui's sources, once its branch has merged here.
  const uiSrc = join(root, 'desk', 'ui', 'src');
  const files = [...readdirSync(join(root, 'desk', 'bin'), { recursive: true }).map((f) => join('desk', 'bin', f)), ...(existsSync(uiSrc) ? readdirSync(uiSrc, { recursive: true }).map((f) => join('desk', 'ui', 'src', f)) : [])]
    .filter((f) => /\.(m?js|jsx)$/.test(f));
  const readers = files.filter((f) => /quota-per-ticket\.mjs|quota-requests\.json/.test(readFileSync(join(root, f), 'utf8'))).sort();
  t('DS-1446 AC8 only the local Levers view and page read the quota figures', j(readers), j(['desk/bin/levers-page.mjs', 'desk/bin/levers-view.mjs', 'desk/bin/quota-per-ticket.mjs']));
  const ui = files.filter((f) => /desk-ui|desk-q-model|ui\/src/.test(f));
  t('DS-1446 AC8 desk-ui\'s usage view reads none of them', ui.some((f) => f.endsWith('desk-q-model.mjs')) && ui.every((f) => !/quota-per-ticket|quota-requests|quota-weights|panels\.quota|\bquota\.tickets\b/.test(readFileSync(join(root, f), 'utf8'))), true);
}

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
