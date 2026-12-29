#!/usr/bin/env node
// Measures the installed Desk app and prints what it found, which a follow-step checker may run
// (follow-steps.mjs FOLLOW_REPORTS):
//   node desk-app-check.mjs [--shift] [--opens] [--memory] [--figures]     all four with none named
//     --shift     each pane's layout shift at 1440x900: cold, opened with nothing saved, then warm, opened
//                 again with what the first left saved. A pane that did not finish loading is not measured
//     --opens     how long the Inbox detail, a Repos row's page and a Queue row's page take to draw, over
//                 OPENS opens each
//     --memory    the Desk service's memory and how long it has been up; before STEADY_S it says when to ask
//                 again and gives no figure
//     --figures   the Usage & costs totals at 7 days, the sidebar's Inbox count and the Dock badge
// Each run ends with the computer's load average and its cores, which any time above is read against.
//
// The app it opens is a second, hidden copy of Desk.app with a data folder of its own, deleted after
// (desk/shell/app.mjs MEASURE): it takes no focus, and refuses every request that would change
// something, so a Desk already open keeps its window and its saved data.
// Exit 0 once anything was measured, 1 when nothing could be, 2 for arguments it does not take.
import { cpus, loadavg, tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { appPath } from './desk-app.mjs';
import { listener } from './desk-ui-bench.mjs';
import { PRELOAD_HEADER } from './desk-ui-preload.mjs';
import { execOut } from './desk-ui-ticket.mjs';
import { MEMORY_BUDGET, mb } from './desk-ui-timing.mjs';
import { port } from './desk-ui.mjs';
import { findPlaywright, importPlaywright } from './find-playwright.mjs';
import { readInstalled } from './installed.mjs';
import { isMain } from './is-main.mjs';
import { parsePs, psArgs } from './ps-rows.mjs';
import { quantile } from './quantile.mjs';
import { etimeSeconds } from './suite-wait.mjs';

const MEASURES = ['--shift', '--opens', '--memory', '--figures'];
const SIZE = [1440, 900];
const OPENS = 20;
// How long the service must have been up for its memory to have settled, in seconds.
const STEADY_S = 60 * 60;
// The argument that opens Desk.app to be measured (desk/shell/app.mjs MEASURE).
const MEASURE = '--desk-measure';
const OPEN_MS = 60 * 1000;
// How long a pane may take to finish loading, how long it must then stay finished, and how long one open may take.
const TIMES = { load: 30 * 1000, quiet: 1000, draw: 10 * 1000 };

const pad = (s, n) => String(s).padEnd(n);
const lastLine = (e) => String(e?.message ?? e).split('\n')[0];

// ---- the page --------------------------------------------------------------------------------------
// The reads the page has out, and those that went wrong, since the last reset(). A preload's is left out: it
// is for a screen not open yet. So are the change stream, which never ends, and a read the page called off.
function readsOf(page) {
  let open = new Map(), bad = new Map();
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() === 'GET' && pathname.startsWith('/api/') && pathname !== '/api/events' && !r.headers()[PRELOAD_HEADER]) open.set(r, pathname);
  });
  page.on('response', (r) => { const path = open.get(r.request()); if (path && r.status() >= 500) bad.set(path, `answered ${r.status()}`); });
  page.on('requestfinished', (r) => open.delete(r));
  page.on('requestfailed', (r) => { const path = open.get(r); open.delete(r); if (path && !/ABORTED/.test(r.failure()?.errorText ?? '')) bad.set(path, 'did not answer'); });
  return {
    reset() { open = new Map(); bad = new Map(); },
    out: () => [...new Set(open.values())],
    bad: () => [...bad].map(([path, why]) => `${path} ${why}`),
  };
}

const BUSY = '[aria-busy="true"]';
// Waits until pane `title` shows and has finished loading: nothing in it busy and no read out, for `quiet` ms
// running. -> null, or why it had not within `load` ms, or what it could not read.
async function finished(page, reads, title, times) {
  const end = Date.now() + times.load;
  let since = null, why = '';
  while (Date.now() < end) {
    const at = await page.evaluate((busy) => ({ title: document.querySelector('[data-page-title]')?.textContent ?? null, busy: !!document.querySelector(busy) }), BUSY).catch(() => null);
    const out = reads.out();
    why = at?.title !== title ? 'it did not open' : out.length ? `still reading ${out.join(', ')}` : at.busy ? 'still loading' : null;
    if (why) since = null;
    else if (Date.now() - (since ??= Date.now()) >= times.quiet) return reads.bad().join(', ') || null;
    await new Promise((r) => { setTimeout(r, 50); });
  }
  return `${why || 'it kept loading'} after ${times.load / 1000} s`;
}

// Run in the page: this window's kept state gone and `path` the place it opens at, with `cold` everything Desk saved gone too.
async function startAt({ path, cold }) {
  sessionStorage.clear();
  if (cold) {
    localStorage.clear();
    for (const k of await caches.keys()) await caches.delete(k);
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    for (const { name } of await indexedDB.databases()) await new Promise((ok) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = ok; r.onerror = ok; r.onblocked = ok; });
  }
  sessionStorage.setItem('desk:kept:path', JSON.stringify(path));
}
// Loads the app at `path`, from a page of the server's own that is not the app, so nothing the app holds is written back.
async function load(page, reads, origin, path, cold) {
  await page.goto(`${origin}/sw.js`);
  await page.evaluate(startAt, { path, cold });
  reads.reset();
  await page.goto(`${origin}/`);
}

// Run in the page: every layout shift since it loaded that no key or click had just caused, and whether it has drawn at all.
const shiftsDrawn = () => new Promise((resolve) => {
  const drawn = performance.getEntriesByName('first-contentful-paint').length > 0;
  const seen = [];
  const take = (list) => { for (const e of list) if (!e.hadRecentInput) seen.push([e.startTime, e.value]); };
  const watch = new PerformanceObserver((l) => take(l.getEntries()));
  watch.observe({ type: 'layout-shift', buffered: true });
  setTimeout(() => { take(watch.takeRecords()); watch.disconnect(); resolve({ drawn, seen }); }, 100);
});
// Cumulative Layout Shift as browsers define it: the worst run of shifts under 1 s apart and 5 s long.
function scoreOf(shifts) {
  let worst = 0, sum = 0, first = -Infinity, last = -Infinity;
  for (const [at, value] of [...shifts].sort((a, b) => a[0] - b[0])) {
    if (at - last >= 1000 || at - first >= 5000) { sum = 0; first = at; }
    last = at;
    sum += value;
    worst = Math.max(worst, sum);
  }
  return worst;
}

// The panes the app's sidebar opens: [{ id, title }].
const panesOf = (page) => page.evaluate(() => [...document.querySelectorAll('nav [data-nav]')].filter((b) => b.tagName === 'BUTTON' && b.title.includes('⌘'))
  .map((b) => ({ id: b.dataset.nav, title: b.title.replace(/ ⌘.*$/, '') })));

async function shift({ page, reads, origin, times }) {
  const panes = await panesOf(page);
  if (!panes.length) throw new Error('the app shows no panes');
  const rows = [];
  let any = false;
  for (const { id, title } of panes) {
    const got = [];
    for (const cold of [true, false]) {
      await load(page, reads, origin, `/${id}`, cold);
      const why = await finished(page, reads, title, times);
      const { drawn, seen } = await page.evaluate(shiftsDrawn);
      if (!why && drawn) any = true;
      got.push(why || !drawn ?`not measured (${why ?? 'the window drew nothing'})` : scoreOf(seen).toFixed(3));
    }
    rows.push(`  ${pad(title, 16)} cold ${got[0]} · warm ${got[1]}`);
  }
  return { any, lines: [`layout shift at ${SIZE.join('x')}, cold (nothing saved) and warm (opened again)`, ...rows] };
}

// Run in the page: clicks the `n`th `row` and times it until `drawn` shows with nothing busy and that frame is out.
// -> ms, or null past `limit`.
const openRow = ({ row, n, drawn, busy, limit }) => new Promise((resolve) => {
  const rows = document.querySelectorAll(row);
  setTimeout(() => resolve(null), limit);
  const start = performance.now();
  rows[n % rows.length].click();
  const look = () => {
    if (document.querySelector(drawn) && !document.querySelector(busy)) requestAnimationFrame(() => resolve(performance.now() - start));
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});
const press = (page, key, metaKey = false) => page.evaluate((k) => { document.body.dispatchEvent(new KeyboardEvent('keydown', { ...k, bubbles: true, cancelable: true })); }, { key, metaKey });
const BACK = (page) => press(page, '[', true);
const CLOSE = (page) => press(page, 'Escape');
const INBOX = { row: '[data-list] [data-item], [data-list] [data-ask-open]', drawn: '[data-detail]' };
const REPO = { row: 'tr[data-repo][data-preload]', drawn: '[data-counts]' };
const TICKET = { row: 'tr[data-row][data-preload]', drawn: '[data-key-row]' };

// Opens `what`'s rows in turn, OPENS times, `back` putting the list back after each. -> { any, line }: whether any drew, and how long they took.
async function timeOpens(page, name, { row, drawn }, back, times) {
  if (!await page.locator(row).count()) return { any: false, line: `  ${pad(name, 20)} not measured (there is none to open)` };
  const took = [];
  for (let n = 0; n < OPENS; n += 1) {
    took.push(await page.evaluate(openRow, { row, n, drawn, busy: BUSY, limit: times.draw }));
    await back(page);
    await page.waitForSelector(drawn, { state: 'detached', timeout: times.draw });
    await page.waitForSelector(row, { state: 'attached', timeout: times.draw });
  }
  const done = took.filter((x) => x != null), ms = (q) => `${Math.round(quantile(done, q))} ms`;
  const late = took.length - done.length;
  const over = late ? ` · ${late} of ${took.length} had not drawn after ${times.draw / 1000} s` : '';
  return { any: done.length > 0, line: `  ${pad(name, 20)} ${done.length ? `median ${ms(0.5)} · 95th percentile ${ms(0.95)} · slowest ${ms(1)}` : 'not measured'}${over}` };
}
async function opens(app) {
  const { page, reads, origin, times } = app;
  const at = async (id, title) => {
    await load(page, reads, origin, `/${id}`, false);
    const why = await finished(page, reads, title, times);
    if (why) throw new Error(`${title}: ${why}`);
  };
  const got = [];
  await at('inbox', 'Inbox');
  // The Inbox opens its only item, or a production-broken one, by itself.
  await CLOSE(page);
  await page.waitForSelector(INBOX.drawn, { state: 'detached', timeout: times.draw });
  got.push(await timeOpens(page, 'Inbox detail', INBOX, CLOSE, times));
  await at('repos', 'Repos');
  got.push(await timeOpens(page, "Repos row's page", REPO, BACK, times));
  // A Queue with a ticket in it: the first of the repos' that has one.
  const repos = await page.locator(REPO.row).count();
  for (let n = 0; n < repos; n += 1) {
    await page.evaluate(openRow, { ...REPO, n, busy: BUSY, limit: times.draw });
    if (await page.locator(TICKET.row).count()) break;
    if (n === repos - 1) break;
    await BACK(page);
    await page.waitForSelector(REPO.row, { state: 'attached', timeout: times.draw });
  }
  got.push(await timeOpens(page, "Queue row's page", TICKET, BACK, times));
  return { any: got.some((x) => x.any), lines: [`open times, ${OPENS} opens each, from the click to the page drawn`, ...got.map((x) => x.line)] };
}

async function figures({ page, reads, origin, times, badge }) {
  await load(page, reads, origin, '/usage', false);
  await page.getByRole('radio', { name: '7 days', exact: true }).click({ timeout: times.load });
  const why = await finished(page, reads, 'Usage & costs', times);
  const said = await page.evaluate(() => {
    const text = (s) => document.querySelector(s)?.textContent.trim() ?? null;
    return { week: !!document.querySelector('#tokens-by-day + span')?.textContent.includes('last 7 days'), total: text('[data-tokens-total]') ?? text('[data-tokens-state="empty"]'),
      nav: !!document.querySelector('[data-nav="inbox"]'), inbox: text('[data-nav="inbox"] [data-badge="inbox"]') };
  });
  const total = why ? `not measured (${why})` : said.week && said.total ? said.total : 'not measured (the page shows no 7-day total)';
  const dock = await badge();
  return { any: true, lines: ['figures the app shows', `  Usage & costs, 7 days: ${total}`, `  sidebar's Inbox count: ${said.nav ? said.inbox ?? '0 (no count drawn)' : 'not measured (no sidebar)'}`, `  Dock badge: ${dock || 'none'}`] };
}

// ---- the service -------------------------------------------------------------------------------------
const PS_COLUMNS = 'pid=,rss=,etime=';
// The Desk service's process: { rss (bytes), up (seconds) }, or null when none listens.
async function serviceNow() {
  const pid = await listener(port());
  if (!pid) return null;
  const [p] = parsePs((await execOut('ps', psArgs(PS_COLUMNS, [pid]), {})).stdout, PS_COLUMNS);
  return p ? { rss: p.rss * 1024, up: etimeSeconds(p.etime) } : null;
}
const upText = (s) => { const m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
async function memory(service, now) {
  const s = await service();
  if (s?.up == null) throw new Error('no Desk service is running');
  return { any: true, lines: [s.up < STEADY_S
    ? `service memory: not judged yet, the service has been up ${upText(s.up)}. Ask again after ${new Date(now() + (STEADY_S - s.up) * 1000).toISOString()}, once it has been up an hour`
    : `service memory: ${mb(s.rss)} MB, ${s.rss > MEMORY_BUDGET ? 'over' : 'within'} its ${mb(MEMORY_BUDGET)} MB budget, up ${upText(s.up)}`] };
}

// ---- the app -----------------------------------------------------------------------------------------
// Opens the installed app to be measured: { page, origin, badge, close }.
async function openInstalled() {
  const app = appPath(), found = findPlaywright(), origin = `http://127.0.0.1:${port()}`;
  if (!existsSync(app)) throw new Error(`no Desk.app at ${app}; run install.sh`);
  // A Desk.app older than this command would open a window on the screen and share the open one's data.
  let packed = null;
  try { packed = readFileSync(join(app, 'Contents', 'Resources', 'app.asar')); } catch { /* said below */ }
  if (!packed?.includes(MEASURE)) throw new Error('the installed Desk.app cannot be opened hidden: it is older than this command. Run install.sh');
  if (!found.entry) throw new Error(`playwright not found (tried: ${found.tried.join(', ')}); run install.sh`);
  const data = mkdtempSync(join(tmpdir(), 'desk-app-check-'));
  const drop = () => rmSync(data, { recursive: true, force: true });
  process.on('exit', drop);
  let electron = null;
  const close = async () => { await electron?.close().catch(() => {}); drop(); };
  try {
    const { _electron } = await importPlaywright(found);
    electron = await _electron.launch({ executablePath: join(app, 'Contents', 'MacOS', 'Desk'), args: [`${MEASURE}=${data}`], timeout: OPEN_MS });
    const page = await electron.firstWindow({ timeout: OPEN_MS });
    await page.waitForURL((u) => u.origin === origin, { timeout: OPEN_MS }).catch(() => { throw new Error(`the app did not sign in to the Desk service on ${origin}`); });
    return { page, origin, close, badge: () => electron.evaluate(({ app: a }) => a.dock?.getBadge() ?? '') };
  } catch (e) { await close(); throw e; }
}

// `open` stands in for the installed app, `service` for its process and `loads` for the computer's load, in the tests.
export async function main(argv, { open = openInstalled, service = serviceNow, loads = () => [loadavg()[0], cpus().length], times = TIMES, now = Date.now, out = (s) => console.log(s) } = {}) {
  const odd = argv.find((a) => !MEASURES.includes(a));
  if (odd) { console.error(`desk-app-check: ${odd} is not one of ${MEASURES.join(', ')}`); return 2; }
  const asked = argv.length ? MEASURES.filter((m) => argv.includes(m)) : MEASURES;
  const commit = readInstalled()?.commit;
  out(`desk-app-check · ${new Date(now()).toISOString()} · installed release ${commit ? commit.slice(0, 12) : 'unknown'}`); // cut-ok: a sha
  let measured = false, app = null;
  const NAMES = { '--shift': 'layout shift', '--opens': 'open times', '--memory': 'service memory', '--figures': 'figures' };
  const take = async (what, run) => {
    try { const { any, lines } = await run(); for (const l of lines) out(l); measured ||= any; } catch (e) { out(`${NAMES[what]}: not measured (${lastLine(e)})`); }
  };
  if (asked.includes('--memory')) await take('--memory', () => memory(service, now));
  const drawn = asked.filter((m) => m !== '--memory');
  if (drawn.length) {
    try {
      app = await open();
      app = { ...app, times, reads: readsOf(app.page) };
      const size = await app.page.evaluate(() => [innerWidth, innerHeight]);
      if (size.join() !== SIZE.join()) throw new Error(`its window is ${size.join('x')}, not ${SIZE.join('x')}`);
      await app.page.waitForSelector('nav [data-nav]', { timeout: times.load });
      for (const what of drawn) await take(what, () => ({ '--shift': shift, '--opens': opens, '--figures': figures })[what](app));
    } catch (e) { for (const what of drawn) out(`${NAMES[what]}: not measured (${lastLine(e)})`); }
    finally { await app?.close?.(); }
  }
  const [load, cores] = loads();
  out(`load average ${load.toFixed(1)} on ${cores} cores${load > cores ? ', more than it has: a time limit missed now is no failure, so ask again once it is lower' : ''}`);
  return measured ? 0 : 1;
}

if (isMain(import.meta.url, process.argv[1])) process.exit(await main(process.argv.slice(2)));
