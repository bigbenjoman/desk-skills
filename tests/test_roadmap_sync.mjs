// suite: roadmap sync (the roadmap page's per-ticket measures kept to the levers view once a day)
// layer: L1
// covers: desk/bin/roadmap-sync.mjs
// A fixture levers view and a fixture page in Confluence storage format. Confluence and desk's Atlassian sign-in
// are stubbed: no call leaves the suite.
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const T = scratch('roadmap-sync-');
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_AUTOPILOT_STATE']) delete process.env[k];
const R = await import('../desk/bin/roadmap-sync.mjs');
const { readAsks } = await import('../desk/bin/asks.mjs');

const SLUG = 'bigbenjoman__desk-skills';
const metric = (to_date, last_week, before) => ({ callouts: { to_date, last_week }, baseline: { value: before } });
// `compared` is the repo's cost since its levers started against before: [ratio, lo90, hi90], or a state with no ratio.
const viewOf = (cost, compared = 'too_few', repo = 'desk-skills') => ({ repos: [{ slug: SLUG, name: 'desk-skills' }, { slug: 'acme__web', name: 'web' }], panels: { trends: {
  compared: [{ repo, follow_days: 7, ...(Array.isArray(compared) ? { state: 'ready', ratio: compared[0], lo90: compared[1], hi90: compared[2] } : { state: compared, ratio: null, lo90: null, hi90: null }) }],
  metrics: { cost: metric(cost, 29.05, 17.52), tokens: metric(43.8e6, 47.4e6, 38.9e6), time: metric(8.5, 8.6, null), fixes: metric(1.07, 1.34, 0.13) } } } });

const row = (label, now, before, last, status = 'At risk', where = 'Prose a person wrote') =>
  `<tr><td><p><strong>${label}</strong></p></td><td><p>${status}</p></td><td><p>${now}</p></td><td><p>${before}</p></td><td><p>${last}</p></td><td><p>${where}</p></td></tr>`;
const TABLE = '<table data-layout="default"><tbody><tr><th><p>Per ticket</p></th><th><p>Status</p></th><th><p>Now</p></th><th><p>Before levers</p></th><th><p>Last week</p></th><th><p>Where it stands</p></th></tr>'
  + row('Cost per ticket', '$24.38', '$17.52', '$29.05') + row('Tokens per ticket', '43.7M', '38.9M', '47.4M')
  + row('Time per ticket, median, first start to merge', '8.5h', '—', '8.6h', 'Not started') + row('Fix tries per ticket', '1.07', '0.13', '1.34', 'Blocked')
  + row('Fixed price per ticket: subscription fees divided by tickets merged', 'Not measured', '—', '—', 'Blocked') + '</tbody></table>';
const BEFORE = '<h2>Theme 2: cut token spend</h2><p>Lead &amp; prose.</p>';
const AFTER = '<p>Every plan step.</p><h3>The cuts</h3><table><tbody><tr><th><p>Now</p></th></tr></tbody></table>';
const PAGE = `${BEFORE}<h3>Per-ticket measures and the plan</h3><p>Built daily.</p>${TABLE}${AFTER}`;

// ---- the table ----
{
  const cells = R.cellsOf(R.figuresOf(viewOf(24.42)));
  t('figures as the tiles format them', cells.cost, { now: '$24.42', before: '$17.52', last: '$29.05' });
  t('a metric with no baseline shows a dash', cells.time.before, '—');
  const r = R.rewriteTable(PAGE, cells);
  t('only the cells whose figure moved change', r.changed, ['cost Now', 'tokens Now']);
  t('the cost cell shows the new figure', r.body.includes('<td><p>$24.42</p></td>'), true);
  t('everything before the table is kept byte for byte', r.body.startsWith(`${BEFORE}<h3>Per-ticket measures and the plan</h3><p>Built daily.</p>`), true);
  t('everything after the table is kept byte for byte', r.body.endsWith(AFTER), true);
  t('status and prose cells are kept', r.body.split('At risk').length - 1 === 2 && r.body.includes('Prose a person wrote'), true);
  t('the fixed-price row is left alone', r.body.includes('<td><p>Not measured</p></td>'), true);
  t('the same figures again change nothing', R.rewriteTable(r.body, cells), { body: r.body, changed: [] });
  t('no heading: refused, body unchanged', R.rewriteTable('<p>x</p>', cells).error, 'no "Per-ticket measures and the plan" heading on the page');
  t('a table under a later heading is not taken', R.rewriteTable('<h3>Per-ticket measures and the plan</h3><h3>Other</h3>' + TABLE, cells).error, 'no table under "Per-ticket measures and the plan"');
  for (const dash of ['&mdash;', '&#8212;', '&#x2014;']) {
    const stored = r.body.replace('<td><p>—</p></td><td><p>8.6h</p>', `<td><p>${dash}</p></td><td><p>8.6h</p>`);
    t(`a dash stored as ${dash} matches its figure: no change, body unchanged`, stored.includes(dash) && R.rewriteTable(stored, cells), { body: stored, changed: [] });
  }
  t('an escaped entity is read as its text, not decoded twice', R.rewriteTable(r.body.replace('<td><p>—</p></td><td><p>8.6h</p>', '<td><p>&amp;mdash;</p></td><td><p>8.6h</p>'), cells).changed, ['time Before levers']);
  t('a missing column: refused', R.rewriteTable(PAGE.replace('<p>Last week</p>', '<p>Week</p>'), cells).error, 'the table has no Last week column');
}

// ---- links and the sign-in ----
t('a page link', R.pageOf('https://desk-skills.atlassian.net/wiki/spaces/~5570/pages/65870/Desk+roadmap'), { site: 'https://desk-skills.atlassian.net', id: '65870' });
t('not a page link', R.pageOf('https://example.com/roadmap'), null);
t('a page off Atlassian Cloud gets no token', R.pageOf('https://evil.example.com/wiki/spaces/X/pages/65870/Desk'), null);
{
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = join(T, 'creds');
  mkdirSync(dir, { recursive: true });
  t('no sign-in files: an error naming the folder, not a token', R.atlassianAuth(dir), { error: `desk's Atlassian sign-in (jira-email and atlassian-token in ${dir}) is missing or empty` });
  writeFileSync(join(dir, 'jira-email'), 'a@b.c\n');
  writeFileSync(join(dir, 'atlassian-token'), ' tok \n');
  t('Basic auth from the files desk-jira reads, whitespace dropped', R.atlassianAuth(dir).auth, Buffer.from('a@b.c:tok').toString('base64'));
}

// ---- the daily run ----
const DAY = Date.parse('2026-12-15T09:00:00Z');
const NEXT = DAY + 24 * 3600e3;
const stubConfluence = (body = PAGE) => {
  const page = { title: 'Desk roadmap', version: 7, body };
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push(init.method ?? 'GET');
    if ((init.method ?? 'GET') === 'GET') return { ok: true, json: async () => ({ title: page.title, version: { number: page.version }, body: { storage: { value: page.body } } }) };
    const sent = JSON.parse(init.body);
    page.version = sent.version.number; page.body = sent.body.value;
    return { ok: true, json: async () => ({ version: { number: page.version } }) };
  };
  return { page, calls, fetch };
};
const cfgOf = (rows) => (id) => rows[id] ?? null;
const URL = 'https://desk-skills.atlassian.net/wiki/spaces/~5570/pages/65870/Desk+roadmap';
const CREDS = () => ({ auth: Buffer.from('a@b.c:tok').toString('base64') });
const NO_CREDS = () => ({ error: 'desk\'s Atlassian sign-in (jira-email and atlassian-token in /x) is missing or empty' });
{
  const state = join(T, 'unset');
  t('row unset: nothing runs', await R.run({ slug: SLUG, now: DAY, state, cfg: cfgOf({}), readView: () => viewOf(24.42) }), []);
  t('row none: nothing runs', await R.run({ slug: SLUG, now: DAY, state, cfg: cfgOf({ 'roadmap-page': 'none' }), readView: () => viewOf(24.42) }), []);
}
{
  const state = join(T, 'dry');
  const c = stubConfluence();
  const lines = await R.run({ slug: SLUG, now: DAY, state, cfg: cfgOf({ 'roadmap-page': URL }), readView: () => viewOf(24.42), fetch: c.fetch, creds: NO_CREDS });
  t('no sign-in: writes nothing and says what it would', lines, ['roadmap sync: desk\'s Atlassian sign-in (jira-email and atlassian-token in /x) is missing or empty, so nothing was written; it would write Cost per ticket: $24.42 to date, $17.52 before levers, $29.05 last week; Tokens per ticket: 43.8M to date, 38.9M before levers, 47.4M last week; Time per ticket: 8.5h to date, — before levers, 8.6h last week; Fix tries per ticket: 1.07 to date, 0.13 before levers, 1.34 last week']);
  t('no sign-in: Confluence is never called', c.calls, []);
  t('a second run the same day does nothing', await R.run({ slug: SLUG, now: DAY + 3600e3, state, cfg: cfgOf({ 'roadmap-page': URL }), readView: () => viewOf(24.42), fetch: c.fetch, creds: NO_CREDS }), []);
}
{
  const state = join(T, 'live');
  const c = stubConfluence();
  const cfg = cfgOf({ 'roadmap-page': URL });
  const first = await R.run({ slug: SLUG, now: DAY, state, cfg, readView: () => viewOf(24.42), fetch: c.fetch, creds: CREDS });
  t('with the token: one new page version', first, ['roadmap sync: published version 8, changing cost Now, tokens Now']);
  t('with the token: read then written once', c.calls, ['GET', 'PUT']);
  const second = await R.run({ slug: SLUG, now: NEXT, state, cfg, readView: () => viewOf(24.42), fetch: c.fetch, creds: CREDS });
  t('unchanged figures the next day publish nothing', second, ['roadmap sync: the page already shows Cost per ticket: $24.42 to date, $17.52 before levers, $29.05 last week; Tokens per ticket: 43.8M to date, 38.9M before levers, 47.4M last week; Time per ticket: 8.5h to date, — before levers, 8.6h last week; Fix tries per ticket: 1.07 to date, 0.13 before levers, 1.34 last week']);
  t('unchanged figures: read, not written', c.calls, ['GET', 'PUT', 'GET']);
  t('no crossing raises no item', readAsks(state).length, 0);
  // Every later day: the merge-day cost and fix tries move freely, and only the comparison is read for a crossing.
  let days = 0;
  const next = (...view) => R.run({ now: NEXT + (days += 1) * 24 * 3600e3, state, slug: SLUG, cfg, readView: () => viewOf(...view), fetch: c.fetch, creds: CREDS });
  const texts = () => readAsks(state).map((a) => a.text);
  await next(16.9);
  await next(30);
  t('DS-2034 a merge-day cost that passes its before-levers figure raises nothing', texts(), []);
  await next(24, [1.14, 1.02, 1.33]);
  t('DS-2034 the first comparison is where it starts from, so it raises nothing', texts(), []);
  await next(24, 'too_few');
  await next(24, [0.7, 0.6, 0.8], 'web');
  t('DS-2034 too few tickets, or another repo\'s comparison, raises nothing', texts(), []);
  const crossed = await next(24, [0.9, 0.8, 0.96]);
  t('a crossing is logged', crossed[0], 'roadmap sync: raised a needs-you item: Cost per ticket is now below what it was before levers: 10% less than before (90% interval: 20% less to 4% less), over tickets that merged within 7 days');
  t('a crossing raises one needs-you item, from the side it last had', texts(), ['Roadmap: Cost per ticket is now below what it was before levers: 10% less than before (90% interval: 20% less to 4% less), over tickets that merged within 7 days, so its status may need to change (it was above)']);
  await next(24, [0.88, 0.8, 0.95]);
  t('staying below raises no second item', texts().length, 1);
  // An interval that reaches both sides is neither: one item, not one per wobble.
  await next(24, [0.97, 0.9, 1.04]);
  await next(24, [1.02, 0.95, 1.1]);
  t('hovering at before levers raises one item, not one per side', texts().map((x) => x.split(':')[1].trim()), ['Cost per ticket is now below what it was before levers', 'Cost per ticket is now not clearly above or below what it was before levers']);
  const failing = { fetch: async () => ({ ok: false, status: 403 }) };
  const err = await R.run({ now: NEXT + 30 * 24 * 3600e3, state, slug: SLUG, cfg, readView: () => viewOf(16.8), ...failing, creds: CREDS });
  t('an HTTP failure writes nothing and names the status, not the token', err.slice(-1), ['roadmap sync: GET https://desk-skills.atlassian.net/wiki/api/v2/pages/65870 returned HTTP 403, so nothing was written; the next day\'s run tries again']);
}

{
  // The table gone from the page: nothing written, and one needs-you item says so.
  const state = join(T, 'broken');
  const c = stubConfluence('<h2>Desk roadmap</h2><p>No measures here.</p>');
  const lines = await R.run({ slug: SLUG, now: DAY, state, cfg: cfgOf({ 'roadmap-page': URL }), readView: () => viewOf(24.42), fetch: c.fetch, creds: CREDS });
  t('a missing table writes nothing', c.calls, ['GET']);
  t('a missing table is logged', lines[0].startsWith('roadmap sync: no "Per-ticket measures and the plan" heading on the page, so nothing was written and a needs-you item says so'), true);
  t('a missing table raises one needs-you item', readAsks(state).map((a) => a.text), ['Roadmap: the page\'s measures table was not updated: no "Per-ticket measures and the plan" heading on the page']);
}

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
if (fails) process.exitCode = 1;
