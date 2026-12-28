#!/usr/bin/env node
// The roadmap page's per-ticket measures, kept to the levers view's figures once a UTC day (§4 Roadmap
// page). Only the figure cells of the table under the "Per-ticket measures and the plan" heading change:
// the Now, Before levers and Last week columns of the cost, tokens, time and fix-tries rows. Statuses and
// prose are a person's, so where this repo's cost since its levers started moves to another side of its cost
// before (before-levers.mjs sideOf), a needs-you item is raised instead. The table's own figures are grouped by
// merge day, so they are never what a crossing is read from.
//
//   roadmap-sync.mjs run    today's update, once: a later run the same day does nothing
//   roadmap-sync.mjs show   the figures it would write, sending and recording nothing
//
// The page is written through the Confluence REST API with desk's own Atlassian credentials, the
// jira-email and atlassian-token files desk-jira signs in with (beside this repo's config). Without them
// nothing is written, and
// the run says what it would have written.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { addAsk } from './asks.mjs';
import { sideOf } from './before-levers.mjs';
import { isNone } from './config-schema.mjs';
import { configValue, credsDir, repoSlug, repoStateOf, stateDir } from './desk-env.mjs';
import { utcDay } from './desk-spend.mjs';
import { tryLock, unlock } from './dir-lock.mjs';
import { MET, TILES, costChange, costRange, figure } from './levers-page.mjs';
import { leversDir } from './levers-view.mjs';
import { checkItem } from './needs-you-contract.mjs';

export const TABLE_HEADING = 'Per-ticket measures and the plan';
const KEYS = TILES;
const COLUMNS = { now: 'Now', before: 'Before levers', last: 'Last week' };
const HTTP_TIMEOUT_MS = 30_000;

// ---- the figures ---------------------------------------------------------------------------------
// Each tile's figures from the levers view, as the Overview tiles read them (levers-page.mjs tileHtml).
export function figuresOf(view) {
  const metrics = view?.panels?.trends?.metrics ?? {};
  return Object.fromEntries(KEYS.map((k) => {
    const m = metrics[k] ?? {};
    return [k, { now: m.callouts?.to_date ?? null, before: m.baseline?.value ?? null, last: m.callouts?.last_week ?? null }];
  }));
}
export const cellsOf = (figs) => Object.fromEntries(KEYS.map((k) => [k, Object.fromEntries(Object.keys(COLUMNS).map((c) => [c, figure(k, figs[k][c])]))]));

// Repo `slug`'s cost comparison in the view (before-levers.mjs compareCost), or null.
function comparisonOf(view, slug) {
  const name = view?.repos?.find((r) => r.slug === slug)?.name;
  return view?.panels?.trends?.compared?.find((c) => c.repo === name) ?? null;
}

// ---- the table -----------------------------------------------------------------------------------
// Entities Confluence writes for the characters a figure or heading can hold; an unknown one is kept as written.
const NAMED = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", mdash: '—', ndash: '–', minus: '−', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', pound: '£', euro: '€', times: '×', middot: '·' };
const decodeEntities = (s) => s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e) => {
  if (e[0] !== '#') return NAMED[e] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
});
const textOf = (html) => decodeEntities(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// `body` (Confluence storage format) with the measures table's figure cells set to `cells`. Everything
// outside those cells is kept byte for byte, and so is a cell already showing its figure.
// -> { body, changed: [<key> <column>], error? }
export function rewriteTable(body, cells, heading = TABLE_HEADING) {
  const h = [...body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/g)].find((m) => textOf(m[2]) === heading);
  if (!h) return { body, changed: [], error: `no "${heading}" heading on the page` };
  const after = h.index + h[0].length;
  const start = body.indexOf('<table', after);
  const nextHeading = body.slice(after).search(/<h[1-6]\b/);
  if (start < 0 || (nextHeading >= 0 && start > after + nextHeading)) return { body, changed: [], error: `no table under "${heading}"` };
  const end = body.indexOf('</table>', start);
  if (end < 0 || body.slice(start + 6, end).includes('<table')) return { body, changed: [], error: `the table under "${heading}" could not be read` };
  const table = body.slice(start, end);
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)];
  const cellsIn = (row) => [...row[1].matchAll(/<(t[hd])\b([^>]*)>([\s\S]*?)<\/\1>/g)];
  const head = rows.length ? cellsIn(rows[0]).map((c) => textOf(c[3])) : [];
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([c, title]) => [c, head.indexOf(title)]));
  const gone = Object.entries(at).filter(([, i]) => i < 0).map(([c]) => COLUMNS[c]);
  if (gone.length) return { body, changed: [], error: `the table has no ${gone.join(', ')} column` };
  const changed = [];
  const found = new Set();
  let out = table;
  for (const row of rows.slice(1).reverse()) {
    const cs = cellsIn(row);
    const key = KEYS.find((k) => cs.length && textOf(cs[0][3]).startsWith(MET[k].title));
    if (!key) continue;
    found.add(key);
    let inner = row[1];
    // Right to left, so each cell's offset still holds after the one beyond it changed.
    for (const [c, i] of Object.entries(at).sort((a, b) => b[1] - a[1])) {
      const cell = cs[i];
      if (!cell || textOf(cell[3]) === cells[key][c]) continue;
      const open = `<${cell[1]}${cell[2]}>`;
      inner = inner.slice(0, cell.index) + `${open}<p>${escHtml(cells[key][c])}</p></${cell[1]}>` + inner.slice(cell.index + cell[0].length);
      changed.push(`${key} ${COLUMNS[c]}`);
    }
    const rowAt = row.index + row[0].indexOf(row[1]);
    out = out.slice(0, rowAt) + inner + out.slice(rowAt + row[1].length);
  }
  const missing = KEYS.filter((k) => !found.has(k));
  const spliced = body.slice(0, start) + out + body.slice(end); // cut-ok: puts the table back at its tag offsets, never shortens text
  return { body: spliced, changed: changed.reverse(), ...(missing.length ? { error: `no row for ${missing.map((k) => MET[k].title).join(', ')}` } : {}) };
}

// ---- Confluence ----------------------------------------------------------------------------------
// The site and page id of a Confluence Cloud page link, or null: desk's token goes to no other host.
export function pageOf(url) {
  const m = /^(https:\/\/[a-z0-9-]+\.atlassian\.net)\/wiki\/.*?\/pages\/(\d+)(?:[/?#]|$)/i.exec(String(url ?? '').trim());
  return m ? { site: m[1], id: m[2] } : null;
}
async function call(fetch, url, auth, init = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: { Authorization: `Basic ${auth}`, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (!r.ok) throw new Error(`${init.method ?? 'GET'} ${url.replace(/\?.*$/, '')} returned HTTP ${r.status}`);
  return r.json();
}
export async function getPage(fetch, { site, id }, auth) {
  const j = await call(fetch, `${site}/wiki/api/v2/pages/${id}?body-format=storage`, auth);
  return { title: j.title, version: j.version?.number, body: j.body?.storage?.value ?? '' };
}
export async function putPage(fetch, { site, id }, auth, page, body) {
  const j = await call(fetch, `${site}/wiki/api/v2/pages/${id}`, auth, { method: 'PUT', body: JSON.stringify({
    id, status: 'current', title: page.title, body: { representation: 'storage', value: body },
    version: { number: page.version + 1, message: 'desk: per-ticket measures from the levers view' } }) });
  return j.version?.number ?? page.version + 1;
}
// Basic auth from desk's Atlassian email and token files, as desk-jira reads them (whitespace dropped),
// never naming the token in an error.
export function atlassianAuth(dir = credsDir()) {
  const read = (name) => { try { return readFileSync(join(dir, name), 'utf8').replace(/\s+/g, ''); } catch { return ''; } };
  const email = read('jira-email');
  const token = read('atlassian-token');
  if (!email || !token) return { error: `desk's Atlassian sign-in (jira-email and atlassian-token in ${dir}) is missing or empty` };
  return { auth: Buffer.from(`${email}:${token}`).toString('base64') };
}

// ---- the daily run -------------------------------------------------------------------------------
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
// One measure's figures as the table shows them, the period named on each.
export const rowLine = (k, c) => `${MET[k].title}: ${c.now} to date, ${c.before} before levers, ${c.last} last week`;
const summary = (cells) => KEYS.map((k) => rowLine(k, cells[k])).join('; ');

const SIDE = { over: 'above', under: 'below', same: 'not clearly above or below' };
function raiseCrossing(state, c, was, now) {
  const { title } = MET.cost;
  const words = `${title} is now ${SIDE[sideOf(c)]} what it was before levers: ${costChange(c)} before (${costRange(c)}), over tickets that merged within ${c.follow_days} days`;
  const checked = checkItem({
    blocked: `the ${title} status on the Desk roadmap`,
    why_you: 'a roadmap status is your call: desk updates only the figures',
    recommendation: `review the ${title} row's status and where it stands on the roadmap page`,
    if_silent: 'the row keeps its old status while its figures stay current',
  });
  addAsk(state, `Roadmap: ${words}, so its status may need to change (it was ${SIDE[was]})`, now, { contract: checked.contract });
  return words;
}

// -> the lines to log; none where the row is unset or today's run is done.
export async function run({ now = Date.now(), cfg = configValue, state = repoStateOf(stateDir()), slug = repoSlug(),
  readView = () => JSON.parse(readFileSync(join(leversDir(), 'view.json'), 'utf8')), creds = atlassianAuth, fetch = globalThis.fetch } = {}) {
  const url = cfg('roadmap-page');
  if (!url || isNone(url)) return [];
  const page = pageOf(url);
  if (!page) return [`roadmap sync: ${url} is not a Confluence page link`];
  const file = join(state, 'roadmap-sync.json');
  const day = utcDay(now);
  if (readJson(file)?.day === day) return [];
  const lock = join(state, 'roadmap-sync.lock');
  if (tryLock(lock) !== true) return ['roadmap sync: another run holds the lock'];
  try {
    const rec = readJson(file) ?? {};
    if (rec.day === day) return [];
    let view;
    try { view = readView(); } catch (e) { return [`roadmap sync: the levers view could not be read (${e.message}); the next tick tries again`]; }
    const cells = cellsOf(figuresOf(view));
    const lines = [];
    const compared = comparisonOf(view, slug);
    const side = sideOf(compared);
    const was = rec.cost_side;
    if (was && side && was !== side) lines.push(`roadmap sync: raised a needs-you item: ${raiseCrossing(state, compared, was, now)}`);
    const broken = (why) => {
      const checked = checkItem({
        blocked: 'the daily update of the Desk roadmap page\'s per-ticket measures',
        why_you: 'the page is yours to lay out: desk only fills in the figures of the table it finds there',
        recommendation: `put back a table under the "${TABLE_HEADING}" heading with Now, Before levers and Last week columns, or set §4 Roadmap page to none`,
        if_silent: 'the table keeps its old figures, and each day\'s run tries again',
      });
      addAsk(state, `Roadmap: the page's measures table was not updated: ${why}`, now, { contract: checked.contract });
    };
    lines.push(await publish({ page, cells, creds, fetch, broken }));
    mkdirSync(state, { recursive: true });
    writeFileSync(file, `${JSON.stringify({ day, at: new Date(now).toISOString(), cost_side: side ?? was })}\n`);
    return lines;
  } finally { unlock(lock); }
}

async function publish({ page, cells, creds, fetch, broken }) {
  const would = `it would write ${summary(cells)}`;
  const a = creds();
  if (a.error) return `roadmap sync: ${a.error}, so nothing was written; ${would}`;
  try {
    const current = await getPage(fetch, page, a.auth);
    const r = rewriteTable(current.body, cells);
    if (r.error) { broken(r.error); return `roadmap sync: ${r.error}, so nothing was written and a needs-you item says so; ${would}`; }
    if (!r.changed.length) return `roadmap sync: the page already shows ${summary(cells)}`;
    const v = await putPage(fetch, page, a.auth, current, r.body);
    return `roadmap sync: published version ${v}, changing ${r.changed.join(', ')}`;
  } catch (e) {
    return `roadmap sync: ${e.message}, so nothing was written; the next day's run tries again`;
  }
}

// What each subcommand runs.
export const SUBCOMMANDS = {
  async run() { for (const l of await run()) console.log(l); },
  show() {
    const cells = cellsOf(figuresOf(JSON.parse(readFileSync(join(leversDir(), 'view.json'), 'utf8'))));
    for (const k of KEYS) console.log(rowLine(k, cells[k]));
  },
};
async function main([cmd]) {
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: roadmap-sync.mjs run | show'); return 2; }
  await SUBCOMMANDS[cmd]();
  return 0;
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`roadmap-sync: ${e.message}`); process.exitCode = 1; });
