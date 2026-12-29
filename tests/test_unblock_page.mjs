// suite: unblock map pages (a page per repo, kept current by the supervisor tick, and desk-q's Unblock line)
// layer: L2
// covers: desk/bin/unblock-page.mjs desk/bin/unblock-refresh.mjs desk/bin/unblock-view.mjs desk/bin/unblock-open.mjs desk/bin/desk-q-pages.mjs desk/bin/levers-refresh.mjs
// The page over a fixture view, the refresh and the line over fixture queues under a throwaway HOME, DESK_HOME
// and config root. Nothing touches your real ~/.claude or state.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), BIN = join(HERE, '..', 'desk', 'bin');
const T = scratch('unblock-page-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const { AT, LOST, links, mapRepo, nothingHeld } = await import('./unblock-fixture.mjs');
const { STALE_MS, isMapFile, mapFigures, mapRows, renderMap } = await import('../desk/bin/unblock-page.mjs');
const { buildView, unblockDir, withHistory } = await import('../desk/bin/unblock-view.mjs');
const { mapState, recordStopped, refresh } = await import('../desk/bin/unblock-refresh.mjs');
const { unblockLine, mapControl } = await import('../desk/bin/desk-q-pages.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const text = (html) => html.replace(/<style>[^]*?<\/style>|<script>[^]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const part = (html, cls) => new RegExp(`<div class="scroll ${cls}">[^]*?</table></div>`).exec(html)?.[0] ?? '';
const rowsIn = (html, cls) => [...part(html, cls).split('<tbody>')[1]?.matchAll(/<tr[^>]*>[^]*?<\/tr>/g) ?? []].map((m) => text(m[0]));
const page = (repo, opts = {}) => renderMap(repo, { at: AT, name: 'shop', links, ...opts });

// ---- AC1: the page
{
  const html = page(mapRepo()), roots = rowsIn(html, 'roots');
  const rootOf = (key) => mapRepo().roots.find((r) => r.key === key), stepOf = (key) => mapRepo().path.find((s) => s.items.includes(key)), rowOf = (words) => roots.find((r) => r.includes(words)) ?? '';
  t('AC1 the headline says what holds the tickets and who has each root', text(/<p class="lead">.*?<\/p>/.exec(html)[0]), 'Five roots hold 10 tickets. Desk is clearing two, two need you, and one is with someone else.');
  t('AC1 the summary counts', text(/<div class="summary">.*?<\/div><\/div>/.exec(html)[0]), '2 Running 5 Waiting 5 Needs you 1 Put off');
  t('AC1 a row per step in the path\'s order: what it frees, the root, what follows, who acts and where to do it', [roots.length, roots[1]],
    [5, '3 tickets Merge epic #40 Waiting since 08:00 UTC. DEMO-41 starts. Once it merges, DEMO-47 and DEMO-48 can start. Desk is on it Open pull request']);
  t('AC1 a PR with failing checks links its checks', part(html, 'roots').includes('href="https://github.com/acme/shop/pull/52/checks">View checks</a>'), true);
  t('AC1 one person\'s like asks are one row, each named with its question', rowOf('4 together'), '4 tickets One round of production OKs, 4 together DEMO-71 : Approve turning on the flag for DEMO-71 in production? DEMO-72 : Approve turning on the flag for DEMO-72 in production? DEMO-73 : Approve turning on the flag for DEMO-73 in production? DEMO-74 : Approve turning on the flag for DEMO-74 in production? DEMO-71, DEMO-72, DEMO-73 and 1 more start. Needs you Answer in Inbox');
  const prs = Array.from({ length: 9 }, (_, i) => ({ ...rootOf('#52'), id: `pr${i}`, key: `#${60 + i}`, authority: 'person:Sam Person', desk_may_act: 'no' }));
  const round = part(page(mapRepo({ roots: prs, path: [{ ...stepOf('DEMO-71'), action: `one round of PR approvals: ${prs.map((x) => x.key).join(', ')}`, roots: prs.map((x) => x.id) }] })), 'roots');
  t('AC1 every one of a long round is linked, with no Inbox to answer it in', [text(round).includes('One round of PR approvals, 9 together'), prs.filter((x) => round.includes(`/pull/${x.key.slice(1)}">${x.key}</a>`)).length, round.includes('desk://')], [true, 9, false]);
  t('AC1 a question is answered in the Inbox', [part(html, 'roots').includes('href="desk://inbox/acme__shop/DEMO-61/parked">Answer in Inbox</a>'), part(html, 'roots').includes('href="desk://inbox">Answer in Inbox</a>')], [true, true]);
  t('AC1 with no Desk app, it opens the ticket', page(mapRepo(), { links: { ...links, inbox: () => null } }).includes('href="https://acme.atlassian.net/browse/DEMO-61">Open ticket</a>'), true);
  t('AC1 a root desk handed back says so', rowOf('Answer DEMO-61').includes('Needs you Back with you'), true);
  t('AC1 what another root also holds is said', rowOf('Finish DEMO-90'), '0 tickets Finish DEMO-90, in no batch Waiting since 08:00 UTC. Another root also holds DEMO-55 With Dana Ops Open ticket');
  t('AC1 and what comes first', rowsIn(page(mapRepo({ path: [stepOf('DEMO-61'), { ...stepOf('DEMO-90'), after: [stepOf('DEMO-61').step] }] })), 'roots')[1].includes('Do this after: Answer DEMO-61'), true);
  t('AC1 a put-off root that holds nothing else is no row', roots.some((r) => r.includes('DEMO-99')), false);
  t('AC1 the cleared list, each with its evidence', rowsIn(html, 'cleared'), ['11:05 Restart the merge driver It was with desk 4', '09:20 Merge #22 It was with you 3 Pull request']);
  const items = rowsIn(html, 'items');
  t('AC1 the table has every item, with the root that holds it', [items.length, items[0]], [11, 'DEMO-41 One renderer for send and preview Waiting Merge epic #40 Desk']);
  t('AC1 a question\'s own markup is text', [html.includes('<b>names</b>'), html.includes('&lt;b&gt;names&lt;/b&gt;')], [false, true]);
  t('the page loads nothing from the network', [/(?:src|href)="https?:[^"]*\.(?:css|js|png|svg)/.test(html), html.includes("default-src 'none'")], [false, true]);
  t('other repos are a link away', page(mapRepo(), { others: [{ name: 'app', file: 'acme__app.html' }] }).includes('<a href="acme__app.html">app</a>'), true);
  t('a put-off root that others wait behind is a row, put off', mapRows(mapRepo({ path: [{ ...stepOf('DEMO-99'), frees: { count: 2, startable: ['DEMO-41'], closes: ['DEMO-99'], later: [] } }] })).map((x) => x.side), ['off']);
}
// The page's script: the filter, and the note on a page nothing has rebuilt.
{
  const html = page(mapRepo()), script = /<script>([^]*?)<\/script>/.exec(html)[1];
  const node = (x = {}) => ({ on: {}, addEventListener(e, f) { this.on[e] = f; }, getAttribute(k) { return this.attrs?.[k] ?? null; }, ...x });
  const run = (now) => {
    const rows = [...part(html, 'items').matchAll(/<tr data-state="([^"]*)">([^]*?)<\/tr>/g)].map((m) => node({ attrs: { 'data-state': m[1] }, textContent: text(m[2]), hidden: false }));
    const ids = { built: node({ attrs: { 'data-at': AT } }), age: node(), late: node({ hidden: true }), 'late-age': node(), shown: node() }, find = node({ value: '' }), pick = node({ value: 'All' });
    const document = { getElementById: (i) => ids[i] ?? null, querySelector: (q) => (q === '.tools input' ? find : pick), querySelectorAll: () => rows };
    const Clock = class extends Date { static now() { return now; } };
    new Function('document', 'Date', 'setInterval', script)(document, Clock, () => {});
    return { rows, ids, find, pick, visible: () => rows.filter((r) => !r.hidden).length };
  };
  const p = run(Date.parse(AT) + 60_000);
  t('AC1 the filter starts on every item', [p.visible(), p.ids.shown.textContent], [11, '11 of 11 shown']);
  p.pick.value = 'Needs you'; p.pick.on.change();
  t('AC1 it filters by status', [p.visible(), p.ids.shown.textContent], [5, '5 of 11 shown']);
  p.find.value = 'flag 2'; p.find.on.input();
  t('AC1 and by any word of the row with it', p.rows.filter((r) => !r.hidden).map((r) => r.textContent.split(' ')[0]), ['DEMO-72']);
  p.find.value = 'nothing'; p.find.on.input();
  t('AC1 no match says so', p.ids.shown.textContent, 'No matches, 0 of 11 shown');
  t('a page still being rebuilt has no note, one past the limit has', [p.ids.late.hidden, run(Date.parse(AT) + STALE_MS + 60_000).ids.late.hidden], [true, false]);
}
// Its states.
{
  const lost = page(mapRepo({ unexplained: LOST }));
  t('unexplained tickets are said first, and lead the table', [text(/<div class="call warn flex" role="status">.*?<\/div>/.exec(lost)[0]), rowsIn(lost, 'items')[0]],
    ['4 held tickets match no root This is usually a desk bug. Desk has logged it. View the 4 tickets →', 'DEMO-81 Waiting No known root It waits on nothing the graph reads Desk']);
  t('and in the headline', text(/<p class="lead">.*?<\/p>/.exec(lost)[0]), 'Five roots hold 10 tickets. Another 4 have no known cause.');
  const clear = page(nothingHeld());
  t('with nothing held it says so, and still lists what cleared', [text(clear).includes('Nothing is holding the queue Every ticket is running, ready or merged.'), rowsIn(clear, 'cleared').length, clear.includes('What holds the queue')], [true, 2, false]);
  t('with nothing cleared it says so', text(page(mapRepo({ cleared: [] }))).includes('Cleared today No root has cleared since 00:00 UTC.'), true);
  const failed = page(mapRepo(), { failed: { at: '2026-12-21T00:10:00.000Z', why: 'desk could not read the queue', detail: null } });
  t('AC3 a failed build\'s note names both times, with the day of a map from another', text(failed).includes('This map is from 20 Dec, 14:02 UTC The 00:10 update failed because desk could not read the queue. It will try again on its next check.'), true);
  t('a page name is never a path', ['acme__shop.html', '../x.html', 'view.json', 'a/b.html'].map(isMapFile), [true, false, false, false]);
}

// ---- the cleared list and what came back, from two builds
{
  const r = (id, may, more = {}) => ({ id, key: id, label: id, kind: 'ticket', action: `answer ${id}`, who: 'x', desk_may_act: may, frees: { count: 2 }, ...more });
  const { v: version } = buildView([]);
  const v = (at, roots, more = {}) => ({ v: version, at, unread: [], repos: [{ slug: 'a', roots }], ...more });
  const one = withHistory(v('2026-12-20T10:00:00.000Z', [r('A', 'yes'), r('B', 'yes')]), null);
  t('the first build has cleared nothing', [one.repos[0].cleared, one.repos[0].roots.map((x) => x.returned)], [[], [null, null]]);
  const two = withHistory(v('2026-12-20T10:10:00.000Z', [r('B', 'no')]), one);
  t('AC1 a root of the last build that is gone is cleared, at this build', two.repos[0].cleared.map((x) => [x.id, x.at, x.frees]), [['A', '2026-12-20T10:10:00.000Z', 2]]);
  t('one that passed from desk to the person came back, at this build', two.repos[0].roots[0].returned, '2026-12-20T10:10:00.000Z');
  const three = withHistory(v('2026-12-20T10:20:00.000Z', [r('B', 'no'), r('A', 'yes')]), two);
  t('one that is a root again is no longer cleared, and what came back keeps its time', [three.repos[0].cleared, three.repos[0].roots[0].returned], [[], '2026-12-20T10:10:00.000Z']);
  t('with a queue unread, a missing root is not cleared', withHistory(v('2026-12-20T10:30:00.000Z', [], { unread: ['/d/repos/a/queue.json: bad'] }), two).repos[0].cleared.map((x) => x.id), ['A']);
  // A queue unread in one build: its roots are gone, and one that waited on it has another in its place.
  const blind = withHistory(v('2026-12-20T10:15:00.000Z', [r('outside', 'no')], { unread: ['/d/repos/b/queue.json: bad'] }), two);
  t('a queue unread anywhere clears nothing', blind.repos[0].cleared.map((x) => x.id), ['A']);
  const again = withHistory(v('2026-12-20T10:20:00.000Z', [r('C', 'yes')]), blind);
  t('AC1 the next build that reads every queue clears against the last one that did', again.repos[0].cleared.map((x) => [x.id, x.at]), [['B', '2026-12-20T10:20:00.000Z'], ['A', '2026-12-20T10:10:00.000Z']]);
  t('and a root still there keeps when it came back', withHistory(v('2026-12-20T10:20:00.000Z', [r('B', 'no')]), withHistory(v('2026-12-20T10:17:00.000Z', [], { unread: ['b: bad'] }), blind)).repos[0].roots[0].returned, '2026-12-20T10:10:00.000Z');
  t('a first build with a queue unread is no build to compare with', withHistory(v('2026-12-20T10:20:00.000Z', []), withHistory(v('2026-12-20T10:17:00.000Z', [r('outside', 'no')], { unread: ['b: bad'] }), null)).repos[0].cleared, []);
  t('another UTC day starts an empty list', withHistory(v('2026-12-21T00:01:00.000Z', [r('B', 'no')]), two).repos[0].cleared, []);

  // What the unblock pass recorded clearing, which goes back 7 days.
  const line = (id, at) => ({ id, key: id, kind: 'driver', action: `restart ${id}`, who: 'desk', desk_may_act: 'yes', frees: 1, freed: { startable: ['T-1'], closes: [] }, at });
  const listed = (view) => view.repos[0].cleared.map((x) => [x.id, x.at, !!x.freed]), of = (...lines) => () => lines;
  const old = line('Z', '2026-12-18T09:00:00.000Z'), own = line('A', '2026-12-20T10:12:00.000Z');
  t('DS-1812 AC3 what desk recorded is listed for days, beside a root that went missing today', listed(withHistory(v('2026-12-20T10:10:00.000Z', [r('B', 'no')]), one, of(old))), [['A', '2026-12-20T10:10:00.000Z', false], ['Z', '2026-12-18T09:00:00.000Z', true]]);
  const next = withHistory(v('2026-12-20T10:20:00.000Z', [r('B', 'no')]), two, of(own));
  t('DS-1812 AC3 a missing root that desk then records clearing is listed once, as desk recorded it', listed(next), [['A', '2026-12-20T10:12:00.000Z', true]]);
  t('DS-1812 AC3 and once over later builds', listed(withHistory(v('2026-12-20T10:30:00.000Z', [r('B', 'no')]), next, of(own))), [['A', '2026-12-20T10:12:00.000Z', true]]);
  t('DS-1812 AC3 a line from before that root came back does not stand for its next clearing', listed(withHistory(v('2026-12-20T10:10:00.000Z', [r('B', 'no')]), one, of(line('A', '2026-12-20T09:00:00.000Z')))), [['A', '2026-12-20T10:10:00.000Z', false], ['A', '2026-12-20T09:00:00.000Z', true]]);
  t('DS-1812 AC3 nor where a queue was unread since: the last build that had it counts', listed(withHistory(v('2026-12-20T10:20:00.000Z', []), blind, of(line('B', '2026-12-20T10:12:00.000Z')))), [['B', '2026-12-20T10:12:00.000Z', true], ['A', '2026-12-20T10:10:00.000Z', false]]);
  const shown = rowsIn(page(mapRepo({ cleared: [line('Y', '2026-12-20T13:00:00.000Z'), line(mapRepo().roots[0].id, '2026-12-20T12:00:00.000Z'), old] })), 'cleared');
  t('DS-1812 AC3 the page lists today\'s with what each freed, and none that is a root again', shown, ['13:00 Restart Y It was with desk 1']);
}

// ---- AC2, AC3: the refresh
const place = (slug, body) => {
  const dir = join(process.env.DESK_HOME, 'repos', slug), conf = join(process.env.DESK_CONFIG_ROOT, 'repos', slug);
  for (const d of [dir, conf, join(process.env.HOME, '.desk-autopilot', slug)]) mkdirSync(d, { recursive: true });
  writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`${slug.replace('__', '/')}\` |\n\n## 4. Facts\n\n| Field | Value |\n|---|---|\n| Jira site | \`acme.atlassian.net\` |\n`);
  writeFileSync(join(dir, 'queue.json'), JSON.stringify(body));
  return join(dir, 'queue.json');
};
const queue = (tickets) => ({ version: 1, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) });
const asks = (question) => ({ state: 'parked', park: { question, since: '2026-12-20T10:00:00.000Z' } });
const shop = place('acme__shop', queue({ 'S-1': asks('Which name should it have?'), 'S-2': { state: 'running' } }));
place('acme__app', queue({ 'P-1': { state: 'running' } }));
const NOW = Date.parse(AT), dir = unblockDir(), min = 60_000;
const html = (slug) => readFileSync(join(dir, 'pages', `${slug}.html`), 'utf8');
{
  t('before any build there is no map, and desk-q says so', [mapState({ now: NOW }).repos, unblockLine(['acme__shop'], NOW).line], [[], 'Unblock: no map built yet │ Open the map ↗']);
  t('AC2 the first refresh builds a page per repo', [refresh({ now: NOW }), html('acme__shop').includes('Which name should it have?'), text(html('acme__app')).includes('Nothing is holding the queue')], [{ ran: true, ok: true, pages: 2 }, true, true]);
  t('AC2 with no input changed it builds nothing', refresh({ now: NOW + min }), { ran: false, why: 'up_to_date' });
  t('DS-2091 AC3 forced, it builds with no input changed', [refresh({ now: NOW + min, force: true }), mapState({ now: NOW + min }).repos.map((r) => r.builtAt)], [{ ran: true, ok: true, pages: 2 }, [NOW + min, NOW + min]]);
  writeFileSync(shop, JSON.stringify(queue({ 'S-1': { state: 'running' }, 'S-3': asks('Which colour should it be?') })));
  t('AC2 a changed queue rebuilds the pages', [refresh({ now: NOW + 2 * min }).ok, html('acme__shop').includes('Which colour should it be?'), html('acme__shop').includes('Which name should it have?')], [true, true, false]);
  t('AC1 and the root that is gone is in the cleared list', rowsIn(html('acme__shop'), 'cleared'), ['14:04 Answer S-1 It was with you 1 Ticket']);

  writeFileSync(shop, '{ not json');
  const bad = refresh({ now: NOW + 3 * min });
  t('AC3 a queue that cannot be read fails that repo alone', [bad.ok, bad.where.startsWith('shop: desk could not read the queue: '), html('acme__app').includes('update failed')], [false, true, false]);
  t('AC3 its page keeps the last good map, with a note', [html('acme__shop').includes('Which colour should it be?'), text(html('acme__shop')).includes('This map is from 14:04 UTC The 14:05 update failed because desk could not read the queue.')], [true, true]);
  t('AC3 desk-q\'s line says its update failed', unblockLine(['acme__shop'], NOW + 4 * min).line, 'Unblock: map from 2m ago, its last update failed · 1 root holds 1 · top: S-3 frees 1 (you) · 1 needs you │ Open the map ↗');
  writeFileSync(shop, JSON.stringify(queue({ 'S-3': asks('Which colour should it be?') })));
  t('AC3 the next good build clears the note', [refresh({ now: NOW + 5 * min }).ok, html('acme__shop').includes('update failed')], [true, false]);
  const threw = refresh({ now: NOW + 6 * min, build: () => { throw new Error('boom <1>\nat x'); } });
  t('AC3 a build that throws leaves every page on its last good map, with a note', [threw, ['acme__shop', 'acme__app'].map((s) => html(s).includes('update failed because desk hit an error') && html(s).includes('boom &lt;1&gt;'))], [{ ran: true, ok: false, where: 'desk hit an error: boom <1>' }, [true, true]]);
  t('AC3 and the next refresh builds, though no input changed', [refresh({ now: NOW + 7 * min }).ran, html('acme__shop').includes('update failed')], [true, false]);
  const cli = (...args) => JSON.parse(spawnSync(process.execPath, [join(BIN, 'unblock-refresh.mjs'), ...args], { encoding: 'utf8', env: process.env }).stdout);
  t('AC3 a build stopped at its limit is recorded by a second run', [cli('--stopped', 'timeout', '60 seconds', new Date(NOW + 8 * min).toISOString()), html('acme__app').includes('update failed because it ran out of time')], [{ ran: true, ok: false, where: 'it ran out of time: 60 seconds' }, true]);
  t('one a later refresh has built after records nothing', recordStopped({ reason: 'timeout', startedAt: new Date(NOW).toISOString() }), { ran: false, why: 'superseded' });
  refresh({ now: NOW + 9 * min });
  // Desk saved and discarded S-3's generated files, but its hold stands, so the ticket is a root still.
  const state = join(process.env.HOME, '.desk-autopilot', 'acme__shop'), diff = join(state, 'diffs', 'S-3.diff');
  const did = (action, more = {}) => JSON.stringify({ at: new Date(NOW + 9 * min).toISOString(), root: `${state}\tS-3`, kind: 'worktree', key: 'S-3', action, who: 'desk', desk_may_act: 'yes', frees: { startable: [], closes: [] }, result: 'cleared', ...more });
  writeFileSync(join(state, 'unblock-ledger.jsonl'), `${did('save the diff of 2 generated files', { diff })}\n${did('restart its driver')}\n`);
  refresh({ now: NOW + 10 * min });
  const built = JSON.parse(readFileSync(join(dir, 'view.json'), 'utf8'));
  t('DS-1814 AC4 what desk saved on a ticket that is a root still is listed, linking its diff, and an act with no diff there is not',
    [built.repos.find((r) => r.slug === 'acme__shop').roots.map((r) => r.id), rowsIn(html('acme__shop'), 'cleared').filter((x) => !x.includes('S-1')), part(html('acme__shop'), 'cleared').includes(`href="${pathToFileURL(diff).href}">Saved diff</a>`)],
    [[`${state}\tS-3`], ['14:11 Save the diff of 2 generated files It was with desk 0 Saved diff'], true]);
}
// Tickets no root holds are logged once for each change.
{
  const build = (unexplained, at) => () => ({ at, unread: [], repos: [mapRepo({ slug: 'acme__shop', unexplained })] });
  const own = join(T, 'lost'), log = () => readFileSync(join(own, 'unexplained.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).unexplained.length);
  const first = refresh({ now: NOW, dir: own, build: build(LOST, '2026-12-20T14:00:00.000Z') });
  refresh({ now: NOW, dir: own, build: build(LOST, '2026-12-20T14:01:00.000Z') });
  t('tickets that match no root are logged once', [first.lost, log()], ['shop: DEMO-81, DEMO-82, DEMO-83, DEMO-84', [4]]);
  t('AC4 AC5 desk-q\'s line: the tickets with no root, the roots, the first and what it frees, how many need the person, and the link', unblockLine(['acme__shop'], NOW, null, { dir: own }).line,
    'Unblock: 4 tickets match no root (logged) · 5 roots hold 10 · top: One round of production OKs, 4 together frees 4 (you) · 2 need you │ Open the map ↗');
  refresh({ now: NOW, dir: own, build: build([], '2026-12-20T14:02:00.000Z') });
  const line = unblockLine(['acme__shop'], NOW, null, { dir: own });
  t('AC4 with every ticket explained', line.line, 'Unblock: 5 roots hold 10 · top: One round of production OKs, 4 together frees 4 (you) · 2 need you │ Open the map ↗');
  t('AC4 the link is the page\'s file, or its http address while desk-q serves it, and none until it listens', [line.href, unblockLine(['acme__shop'], NOW, null, { dir: own, origin: 'http://127.0.0.1:9/' }).href, unblockLine(['acme__shop'], NOW, null, { dir: own, origin: null }).href ?? null],
    [pathToFileURL(join(own, 'pages', 'acme__shop.html')).href, 'http://127.0.0.1:9/unblock/acme__shop.html', null]);
  t('AC4 a narrow terminal cuts whole fields and keeps the link', unblockLine(['acme__shop'], NOW, 60, { dir: own }).line, 'Unblock: 5 roots hold 10 … │ Open the map ↗');
  t('AC4 an old map says so', unblockLine(['acme__shop'], NOW + 3 * 3_600_000, null, { dir: own }).line.startsWith('Unblock: map built 3h ago · 5 roots hold 10'), true);
  t('a repo not asked for is not counted', unblockLine(['acme__other'], NOW, null, { dir: own }).line, 'Unblock: no map built yet │ Open the map ↗');
  t('the figures count one root per row', mapFigures(mapRepo()).roots, 5);
  t('AC4 a first root that is a PR is named by its number', mapFigures(mapRepo({ path: mapRepo().path.slice(1) })).top, { label: 'epic #40', frees: 3, holds_worker: true, who: 'desk' });
}
// Home counts every repo, and links the map of the one whose root comes first.
{
  const line = unblockLine(['acme__shop', 'acme__app'], NOW + 9 * min);
  t('AC4 Home\'s line over two repos names the repo of the first root', [line.line, line.slug], ['Unblock: 1 root holds 1 · top: shop S-3 frees 1 (you) · 1 needs you │ Open the map ↗', 'acme__shop']);
}
// Opening a map.
{
  const opened = [], said = [];
  let runs = 0;
  const ctl = (now, rebuild) => mapControl({ clock: () => now, opener: (u) => opened.push(u), origin: () => undefined, rebuild: (done) => { runs += 1; rebuild?.(); done(); }, say: (m) => said.push(m), over: () => false });
  const url = pathToFileURL(join(dir, 'pages', 'acme__shop.html')).href;
  ctl(NOW + 10 * min).open('acme__shop');
  t('AC6 a current map opens as it is', [runs, opened, said.at(-1).startsWith('Opened the unblock map of shop in your browser. Built ')], [0, [url], true]);
  ctl(NOW + 30 * min, () => refresh({ now: NOW + 30 * min })).open('acme__shop');
  t('AC6 one over 10 minutes old is rebuilt first', [runs, opened.length, said.slice(-2)], [1, 2, ['Updating the unblock map…', 'Opened the unblock map of shop in your browser. Built just now.']]);
  ctl(NOW).open('acme__none');
  t('a repo with no map after the build says why, and opens nothing', [opened.length, said.at(-1)], [2, "The unblock map isn't built yet: another build is still running. Try again in a moment."]);
}
// ---- /desk-unblock-map's script
{
  const own = join(T, 'opened'), bin = join(T, 'bin'), urls = join(T, 'urls');
  mkdirSync(join(own, '.desk-autopilot'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'open'), `#!/bin/sh\necho "$1" >> "${urls}"\n`, { mode: 0o755 });
  const run = (...args) => {
    const r = spawnSync(process.execPath, [join(BIN, 'unblock-open.mjs'), ...args], { encoding: 'utf8', cwd: T, env: { ...process.env, HOME: own, DESK_PLATFORM: 'darwin', PATH: `${bin}:${process.env.PATH}` } });
    return { code: r.status, out: r.stdout.trim().split('\n'), err: r.stderr.trim() };
  };
  const first = run('shop'), again = run('acme/shop');
  t('DS-1809 AC3 with no map yet it says it builds one first', first.out.slice(0, 2), ['No unblock map yet, building it first…', 'Opened the unblock map of shop in your browser. Built just now.']);
  t('DS-1809 AC1 then the headline and the path in order', [first.code, first.out.slice(2)], [0, ['', '1 blocked ticket(s) come down to 1 root(s). First: S-3, which frees 1 (you).', '1. answer S-3 (you): lets start 1, closes 1']]);
  t('DS-1809 AC2 it opens that repo\'s page', readFileSync(urls, 'utf8').trim().split('\n')[0], pathToFileURL(join(own, '.desk-autopilot', 'unblock', 'pages', 'acme__shop.html')).href);
  t('DS-1809 a map just built opens as it is', [again.code, again.out[0].startsWith('Opened the unblock map of shop in your browser. Built '), again.out.slice(1)], [0, true, first.out.slice(2)]);
  const none = run('nope');
  t('DS-1809 a repo not set up here is refused by name, and opens nothing', [none.code, none.err, readFileSync(urls, 'utf8').trim().split('\n').length], [2, 'No repo "nope". Set up here: app, shop.', 2]);
}
// The refresh takes away the page of a repo that is no longer set up.
{
  const own = join(T, 'gone'), build = (slugs, at) => () => ({ at, unread: [], repos: slugs.map((slug) => mapRepo({ slug })) });
  refresh({ now: NOW, dir: own, build: build(['acme__shop', 'acme__app'], '2026-12-20T14:00:00.000Z') });
  refresh({ now: NOW, dir: own, build: build(['acme__shop'], '2026-12-20T14:01:00.000Z') });
  t('a repo no longer set up keeps no page', [existsSync(join(own, 'pages', 'acme__app.html')), existsSync(join(own, 'pages', 'acme__shop.html'))], [false, true]);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
