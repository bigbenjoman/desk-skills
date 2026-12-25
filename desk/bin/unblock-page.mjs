// The unblock map's pages: one self-contained HTML file per repo, drawn from its part of the unblock view
// (unblock-view.mjs), that opens from file:// with the network off. A row is one step of the view's path, so
// what one person answers at one sitting is one row, and one root to the reader. Pure: unblock-refresh.mjs
// writes the files.
//
//   import { renderMap, mapRows, mapFigures, mapFile, isMapFile } from './unblock-page.mjs'
//   renderMap(repo, { at, name, links, others, failed })   -> the page of `repo`, one of a view's repos, `at` the build's time:
//     links    { pr(slug, n), ticket(key), inbox(key) }: each a URL, or null for a link this computer cannot open
//     others   [{ name, file }]: the other repos' pages
//     failed   { at, why, detail } where a later build failed: `why` ends "The 13:50 update failed because"
import { pathToFileURL } from 'node:url';
import { cutText } from './cut-text.mjs';
import { ageWords, cap, esc, plural } from './levers-page.mjs';
import { andList } from './needs-you-contract.mjs';

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (n) => NUMBERS[n] ?? String(n);
const clip = (s, n) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${cutText(x, n).trimEnd()}…` : x; };
const PUT_OFF = 'Put off';

// A page older than this has missed the rebuilds several supervisor ticks would have made.
export const STALE_MS = 30 * 60 * 1000;

export const mapFile = (slug) => `${slug}.html`;
export const isMapFile = (f) => /^[A-Za-z0-9][A-Za-z0-9._-]*\.html$/.test(f) && !f.includes('..');

// ---- what the page and desk-q's line both say --------------------------------------------------

// Whose a step is to the reader: `off` (put off), `desk` (desk clears it unasked), `you` (the reader's own,
// or desk's after their yes) or `other`.
function sideOf(step, r) {
  const roots = new Map(r.roots.map((x) => [x.id, x]));
  if (step.roots.every((id) => roots.get(id)?.dead)) return 'off';
  if (step.desk_may_act === 'yes') return 'desk';
  return step.desk_may_act === 'ask' || step.authority === `person:${r.me}` ? 'you' : 'other';
}

// A step as the page names it. The view ends a step of several roots with their keys, which the page lists apart.
const titleOf = (step) => cap(step.roots.length > 1 ? `${step.action.replace(/: [^:]*$/, '')}, ${step.roots.length} together` : step.action);

// The rows of the map, in the order to take them: every step but one that is put off and holds nothing that
// is not put off too. -> [{ step, side, title, roots }]
export function mapRows(r) {
  const state = new Map(r.items.map((i) => [i.key, i.state])), roots = new Map(r.roots.map((x) => [x.id, x]));
  return r.path.map((step) => ({ step, side: sideOf(step, r), title: titleOf(step), roots: step.roots.map((id) => roots.get(id)).filter(Boolean) }))
    .filter(({ step, side }) => side !== 'off' || [...step.frees.startable, ...step.frees.closes, ...step.frees.later].some((k) => state.get(k) !== PUT_OFF));
}

// The map in figures: { roots, held, needs_you, unexplained, top }. `held` counts the tickets a root holds, a
// put-off one apart; `top` is the first row: { label, frees, who, holds_worker }, or null; and
// `capped` is the view's.
export function mapFigures(r) {
  const rows = mapRows(r), first = rows[0];
  return {
    roots: rows.length, held: r.items.filter((i) => i.state !== PUT_OFF).length, needs_you: rows.filter((x) => x.side === 'you').length, unexplained: r.unexplained.length,
    top: first ? { label: first.roots.length === 1 && (isPr(first.roots[0]) || ['ticket', 'outside'].includes(first.roots[0].kind)) ? first.roots[0].label : clip(titleOf(first.step), 40), frees: first.step.frees.count, holds_worker: first.step.holds_worker,
      who: first.side === 'off' ? 'put off' : first.side === 'desk' ? 'desk' : first.side === 'you' ? 'you' : first.step.who } : null,
    ...(r.capped ? { capped: r.capped } : {}),
  };
}

// ---- the page's parts --------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const clock = (iso) => new Date(iso).toISOString().slice(11, 16); // cut-ok: a time
// A time in UTC, with its day where that is not `ref`'s.
function when(iso, ref) {
  const d = new Date(iso), same = d.toISOString().slice(0, 10) === new Date(ref).toISOString().slice(0, 10); // cut-ok: a date
  return `${same ? '' : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, `}${clock(iso)}`;
}

const tag = (s, kind = 'neutral') => `<span class="tag ${kind}">${esc(s)}</span>`;
const link = (url, html, cls = '') => (url ? `<a${cls ? ` class="${cls}"` : ''} href="${esc(url)}">${html}</a>` : html);
const table = (cols, rows, cls, label) => `<div class="scroll ${cls}"><table aria-label="${esc(label)}"><thead><tr>${cols.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const tr = (cells, attrs = '') => `<tr${attrs}>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
// Up to three keys by name, then how many more.
const keys = (list) => (list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : andList(list));

const isPr = (x) => x.kind === 'pr' || x.kind === 'epic-pr';
const prNumber = (x) => /^#(\d+)$/.exec(x.key ?? '')?.[1] ?? null;
// Where a root is seen: its pull request, or its ticket.
const rootUrl = (x, slug, links) => (isPr(x) ? (prNumber(x) ? links.pr(x.repo ?? slug, prNumber(x)) : null) : x.kind === 'ticket' || x.kind === 'outside' ? links.ticket(x.key) : null);

// The line under a root's name: what was asked, else what its ticket is, else how long it has waited.
function whyOf(row, r, links, at) {
  const work = new Map(r.items.map((i) => [i.key, i.what]));
  const one = (x) => x.question ?? work.get(x.key) ?? null;
  if (row.roots.length === 1) {
    const [x] = row.roots;
    return esc(clip(one(x), 220)) || (x.since ? `Waiting since ${when(x.since, at)} UTC.` : '');
  }
  // Every root is named and linked: the first few that have words with them, the rest by key alone.
  const key = (x) => link(rootUrl(x, r.slug, links), esc(x.key)), said = row.roots.filter(one).slice(0, 4); // cut-ok: a list
  return [...said.map((x) => `${key(x)}: ${esc(clip(one(x), 110))}`), row.roots.filter((x) => !said.includes(x)).map(key).join(', ')].filter(Boolean).join('<br>');
}

function thenOf({ step }, titles) {
  const chain = step.then[0], out = [];
  if (step.starts.length) out.push(`${keys(step.starts)} ${step.starts.length === 1 ? 'starts' : 'start'}.`);
  if (chain) out.push(`Once ${step.starts.length === 1 && step.starts[0] === chain.key ? 'it' : chain.key} merges, ${keys(chain.frees)} can start.`);
  if (!out.length && step.frees.startable.length) out.push(`${keys(step.frees.startable)} can start once what is ahead merges.`);
  const does = out.length ? esc(out.join(' ')) : step.holds_worker ? 'A free worker has work' : step.frees.later.length ? '' : 'Nothing else waits';
  const notes = [...(step.frees.later.length ? [`Another root also holds ${keys(step.frees.later)}`] : []), ...(step.after.length ? [`Do this after: ${step.after.map((n) => titles.get(n)).filter(Boolean).join('; ')}`] : [])];
  return `${does}${notes.map((n) => `<small>${esc(n)}</small>`).join('')}`;
}

function whoOf(row) {
  const { side, step, roots } = row;
  if (side === 'off') return tag('Put off');
  if (side === 'desk') return tag('Desk is on it');
  if (side === 'other') return tag(step.who === 'owner unknown' ? 'Owner unknown' : `With ${step.who}`);
  const note = roots.some((x) => x.returned) ? 'Back with you' : step.desk_may_act === 'ask' ? 'One yes, then desk does it' : null;
  return `${tag('Needs you', 'warn')}${note ? `<small>${note}</small>` : ''}`;
}

function actionOf(row, slug, links) {
  const [x] = row.roots, many = row.roots.length > 1;
  const inbox = row.side === 'you' && row.roots.every((y) => y.kind === 'ticket') ? links.inbox(many ? null : x.key) : null;
  if (inbox) return link(inbox, 'Answer in Inbox', 'btn');
  const url = many ? null : rootUrl(x, slug, links);
  if (!url) return '';
  if (!isPr(x)) return link(url, 'Open ticket', 'btn');
  return /\bcheck/i.test(row.step.action) ? link(`${url}/checks`, 'View checks', 'btn') : link(url, 'Open pull request', 'btn');
}

function leadOf(rows, f, unexplained) {
  const lost = !unexplained ? '' : unexplained === 1 ? `One ${f.roots ? 'more ' : ''}ticket has no known cause.` : `${f.roots ? `Another ${unexplained}` : plural(unexplained, 'ticket')} have no known cause.`;
  if (!f.roots) return lost;
  const n = (side) => rows.filter((x) => x.side === side).length;
  const holds = `${cap(inWords(f.roots))} ${f.roots === 1 ? 'root holds' : 'roots hold'} ${f.held ? plural(f.held, 'ticket') : 'back free workers'}.`;
  if (lost) return `${holds} ${lost}`;
  const says = [[n('desk'), (c) => `desk is clearing ${inWords(c)}`], [n('you'), (c) => `${inWords(c)} need${c === 1 ? 's' : ''} you`], [n('other'), (c) => `${inWords(c)} ${c === 1 ? 'is' : 'are'} with someone else`], [n('off'), (c) => `${inWords(c)} ${c === 1 ? 'is' : 'are'} put off`]]
    .filter(([c]) => c).map(([c, say]) => say(c));
  return `${holds} ${cap(says.length < 2 ? says.join('') : `${says.slice(0, -1).join(', ')}, and ${says.at(-1)}`)}.`;
}

const call = (title, text, more = '', attrs = '') => `<div class="call warn flex"${attrs} role="status"><b>${title}</b> <span>${text}</span>${more}</div>`;

// `r.cleared` goes back further than the UTC day of `at`, and has what desk cleared that is a root again:
// one is listed only for a diff desk saved there, which stands though its root still does.
function clearedOf(r, links, at) {
  const head = '<h2>Cleared today</h2>', day = (iso) => new Date(iso).toISOString().slice(0, 10), here = new Set(r.roots.map((x) => x.id)); // cut-ok: a date
  const today = (r.cleared ?? []).filter((x) => day(x.at) === day(at) && (x.diff || !here.has(x.id)));
  if (!today.length) return `${head}<p>No root has cleared since 00:00 UTC.</p>`;
  const evidence = (x) => {
    if (x.diff) return link(pathToFileURL(x.diff).href, 'Saved diff');
    const url = x.pr ? links.pr(r.slug, x.pr) : rootUrl(x, r.slug, links);
    return url ? link(url, x.pr || isPr(x) ? 'Pull request' : 'Ticket') : '';
  };
  const whose = (x) => (x.desk_may_act === 'yes' ? 'It was with desk' : x.who === r.me ? 'It was with you' : `It was with ${x.who}`);
  return `${head}${table(['Time UTC', 'What cleared', 'Freed', 'Evidence'], today.map((x) => tr([clock(x.at), `${esc(cap(x.action))}<small>${esc(whose(x))}</small>`, String(x.frees), evidence(x)])), 'cleared', 'Cleared today')}`;
}

function itemsOf(r, links) {
  const all = r.items.length + r.unexplained.length;
  if (!all) return '';
  const rowOf = new Map(r.path.map((s) => ({ step: s, side: sideOf(s, r) })).flatMap((x) => x.step.roots.map((id) => [id, x])));
  const key = (k) => link(links.ticket(k), esc(k));
  const st = (s) => tag(s, s === 'Needs you' ? 'warn' : 'neutral');
  const who = { off: 'No one yet', desk: 'Desk', you: 'You' };
  const body = [
    ...r.unexplained.map((u) => tr([key(u.key), '', st(u.row), `No known root<small>${esc(cap(u.why))}</small>`, 'Desk'], ` data-state="${esc(u.row)}"`)),
    ...r.items.map((i) => { const x = rowOf.get(i.root); return tr([key(i.key), esc(clip(i.what, 140)), st(i.state), esc(x ? clip(titleOf(x.step), 120) : ''), esc(x ? who[x.side] ?? x.step.who : i.who_acts)], ` data-state="${esc(i.state)}"`); }),
  ];
  return `<h2 id="items" tabindex="-1">Every held ticket</h2><div class="flex tools"><input type="search" aria-label="Find a ticket" placeholder="Find a ticket"><select aria-label="Filter by status"><option>All</option><option>Waiting</option><option>Needs you</option><option>${PUT_OFF}</option></select><span class="push muted" role="status" id="shown">${all} of ${all} shown</span></div>`
    + table(['Ticket', 'Work', 'Status', 'Held by', 'Who acts'], body, 'items', 'Every held ticket');
}

function bodyOf(r, links, at) {
  const rows = mapRows(r), f = mapFigures(r), c = r.counts;
  const summary = `<div class="summary">${[[c.running ?? 0, 'Running'], [c.waiting, 'Waiting'], [c.needs, 'Needs you'], [c.putoff, PUT_OFF]].map(([v, l]) => `<div><strong>${v}</strong><small>${l}</small></div>`).join('')}</div>`;
  if (!rows.length && !f.unexplained) {
    const rest = c.putoff ? `${plural(c.putoff, 'ticket')} ${c.putoff === 1 ? 'is' : 'are'} put off. Every other ticket is running, ready or merged.` : 'Every ticket is running, ready or merged.';
    return `${summary}<div class="panel empty"><h2>Nothing is holding the queue</h2><p>${rest}</p></div>${clearedOf(r, links, at)}${itemsOf(r, links)}`;
  }
  const titles = new Map(rows.map((x) => [x.step.step, x.title]));
  const holds = !rows.length ? '' : `<h2>What holds the queue</h2><p>Roots that hold up other work come first, then the ones that free the most.</p>${table(['Frees', 'Root', 'Then', 'Who acts', 'Action'],
    rows.map((x) => tr([`<span class="big">${x.step.frees.count}</span><small>${x.step.frees.count === 1 ? 'ticket' : 'tickets'}</small>`, `<b>${esc(clip(x.title, 160))}</b><small>${whyOf(x, r, links, at)}</small>`, thenOf(x, titles), whoOf(x), actionOf(x, r.slug, links)])), 'roots', 'What holds the queue')}`;
  const lost = f.unexplained ? call(`${plural(f.unexplained, 'held ticket')} ${f.unexplained === 1 ? 'matches' : 'match'} no root`, 'This is usually a desk bug. Desk has logged it.', `<a class="push" href="#items">View the ${f.unexplained === 1 ? 'ticket' : `${f.unexplained} tickets`} →</a>`) : '';
  return `${lost}<p class="lead">${leadOf(rows, f, f.unexplained)}</p>${summary}${holds}${clearedOf(r, links, at)}${itemsOf(r, links)}`;
}

// ---- the page ----------------------------------------------------------------------------------

const LIGHT = '--bg:#fff;--panel:#fcfbf5;--ink:#220a0f;--sub:#655956;--line:#ded9ca;--a:#220a0f;--tint:#fffdd3;--warn:#75490f;--amber:#fff1cd;color-scheme:light';
const DARK = '--bg:#220a0f;--panel:#30171d;--ink:#fffdd3;--sub:#c0b591;--line:#583d40;--a:#ffe500;--tint:#41242b;--warn:#ffe38d;--amber:#4b3015;color-scheme:dark';
const CSS = `:root{${LIGHT}}@media(prefers-color-scheme:dark){:root{${DARK}}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.45 Geist,-apple-system,system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1240px;margin:auto;padding:24px;display:flex;flex-direction:column}main>*{flex:none}
h1,h2,p{margin:0}h1{font-size:24px;letter-spacing:-.7px}h2{font-size:17px;letter-spacing:-.35px}main>h2{margin-top:10px}main>h2+.scroll{margin-top:10px}
p{color:var(--sub);margin:7px 0 12px}p.lead{margin-top:0}small,.muted,.subtle{color:var(--sub);font-weight:400;font-size:12px}small{display:block;margin-top:2px}
a{text-decoration:none;color:var(--a);font-weight:560}a:hover{text-decoration:underline}
.flex{display:flex;align-items:center;gap:9px;flex-wrap:wrap}.push{margin-left:auto}
.pagebar{display:flex;align-items:center;gap:9px;padding-bottom:14px;margin-bottom:18px;border-bottom:1px solid var(--line)}.pagebar svg{width:28px;height:28px}.pagebar nav{display:flex;gap:14px;flex-wrap:wrap;justify-content:flex-end;font-size:12px}.pagebar nav span{color:var(--sub)}
.heading{margin:0 0 16px}
input,select,.btn{border-radius:6px;font:inherit;background:var(--bg);color:inherit;padding:5px 10px;min-height:31px;border:1px solid var(--line)}select,.btn{cursor:pointer;font-weight:500}select:hover,.btn:hover{background:var(--tint);text-decoration:none}.btn{display:inline-flex;align-items:center}
:focus-visible{outline:2px solid var(--a);outline-offset:-2px}h2:focus{outline:none}
.tools{margin:14px 0}.call,.panel{padding:14px 16px;border-radius:8px}.call{margin-bottom:15px}.warn{background:var(--amber);color:var(--warn)}.panel{background:var(--panel);border:1px solid var(--line);margin-bottom:14px}.empty{padding:60px;text-align:center}
.call .detail{flex-basis:100%;color:inherit;margin:0;overflow-wrap:anywhere}
.summary{display:flex;border:1px solid var(--line);border-radius:9px;margin:4px 0 18px;padding:16px 0}.summary>*{padding:0 20px;flex:1;border-right:1px solid var(--line)}.summary>*:last-child{border:0}.summary strong{font-size:23px;display:block;letter-spacing:-.6px}
.scroll{border:1px solid var(--line);border-radius:8px;overflow:auto;margin-bottom:12px}
table{border-spacing:0;width:100%;font-size:13px}td,th{text-align:left;padding:13px 10px;border-bottom:1px solid var(--line)}th{padding-block:10px;background:var(--panel);font-size:12px;color:var(--sub);white-space:nowrap;font-weight:550}tr:last-child td{border-bottom:0}td small{max-width:46ch;overflow-wrap:anywhere}
.tag{display:inline-block;font-size:12px;font-weight:550;padding:2px 7px;border-radius:5px;white-space:nowrap}.neutral{background:var(--panel);color:var(--sub);border:1px solid var(--line)}
.big{font-size:26px;font-weight:600;letter-spacing:-.6px;display:block;line-height:1.1}
.roots td{vertical-align:top}.roots td:first-child{white-space:nowrap;width:104px}.roots td:last-child{text-align:right;white-space:nowrap}.roots th:last-child{text-align:right}.roots td:nth-child(4) small{white-space:nowrap}.items td:first-child{white-space:nowrap}
[hidden]{display:none!important}
@media(max-width:1050px){td,th{padding-inline:7px}.summary>*{padding:0 12px}}@media(max-width:1199px){main{padding:16px}}`;

const LOGO = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#FFE500"/><path fill="#220A0F" d="M13 12H32A20 20 0 1 1 32 52H13V43H32A11 11 0 1 0 32 21H13Z"/><path fill="#220A0F" d="M13 27H28L33 32 28 37H13Z"/></svg>';

// Ages the page when it is opened and every minute after, says so once it is past STALE_MS, and filters the
// ticket table.
const SCRIPT = `(function () {
var ageWords = ${ageWords.toString()};
var built = document.getElementById('built');
function tick() {
  var s = Math.max(0, Math.round((Date.now() - Date.parse(built.getAttribute('data-at'))) / 1000)), words = ageWords(s, true);
  document.getElementById('age').textContent = words;
  var late = document.getElementById('late');
  if (late) { late.hidden = s * 1000 <= ${STALE_MS}; document.getElementById('late-age').textContent = words; }
}
tick();
setInterval(tick, 60000);
var find = document.querySelector('.tools input'), pick = document.querySelector('.tools select');
if (!find) return;
var rows = Array.prototype.slice.call(document.querySelectorAll('.items tbody tr')), shown = document.getElementById('shown');
function filter() {
  var q = find.value.trim().toLowerCase(), n = 0;
  rows.forEach(function (r) {
    var on = r.textContent.toLowerCase().indexOf(q) >= 0 && (pick.value === 'All' || r.getAttribute('data-state') === pick.value);
    r.hidden = !on;
    if (on) n += 1;
  });
  shown.textContent = (n ? n : 'No matches, 0') + ' of ' + rows.length + ' shown';
}
find.addEventListener('input', filter);
pick.addEventListener('change', filter);
filter();
})();`;

export function renderMap(r, { at, name = r.slug, links, others = [], failed = null }) {
  const note = failed ? call(`This map is from ${when(at, failed.at)} UTC`, `The ${clock(failed.at)} update failed because ${esc(failed.why)}. It will try again on its next check.`, failed.detail ? `<small class="detail">${esc(clip(failed.detail, 300))}</small>` : '')
    : call('This map may be out of date', `It was built <span id="late-age"></span>, and desk rebuilds it every few minutes while its supervisor runs. Press w on this repo’s screen in desk-q to rebuild it.`, '', ' id="late" hidden');
  const nav = others.length ? `<nav class="push" aria-label="Repos"><span aria-current="page">${esc(name)}</span>${others.map((o) => `<a href="${esc(o.file)}">${esc(o.name)}</a>`).join('')}</nav>` : `<span class="push subtle">${esc(name)}</span>`;
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Unblock map · ${esc(name)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<div class="pagebar">${LOGO}<b>Desk</b>${nav}</div>
<div class="flex heading"><h1>Unblock map</h1><span class="push subtle" id="built" data-at="${esc(at)}">Built ${when(at, failed?.at ?? at)} UTC · <span id="age">just now</span></span></div>
${note}
${bodyOf(r, links, at)}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
