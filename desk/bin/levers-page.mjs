// The Levers pages: a short set of self-contained HTML files rendered from the Levers view model, each
// from its own slice (levers-slices.mjs, changes-slices.mjs), that open from file:// with the network
// off. index.html is the Overview, levers.html every lever, lever-<name>.html one lever, trends.html the
// trend charts over every repo, trends-<repo>.html one repo's, and changes.html (with changes-<n>.html for older pages) the change log. They word
// nothing the view does not: every figure is the view's, and a page only lays it out. Each page inlines
// a small head (build time, time zone, supervisor heartbeats) as JSON, and a small script ages the page
// when it is opened, switches the charts' range and keeps that choice for the next visit.
//
//   import { renderPages, pageAge } from './levers-page.mjs'
import { cutText } from './cut-text.mjs';
import { andList } from './desk-q-model.mjs';
import { DECISION_RULE, KEPT_STATES as KEPT, REGISTRY, TESTING_STATES, isValued } from './lever-registry.mjs';
import { DAY_MS, addDays } from './day-keys.mjs';
import { money } from './bench-report.mjs';
import { tilde } from './costs.mjs';
import { LEVER_KINDS, leverSlice, leversSlice, overviewSlice, repoId, repoNames, trendsSlice } from './levers-slices.mjs';
import { changesSlices } from './changes-slices.mjs';
import { fmtHours as hrs } from './stuck-time.mjs';
import { ageWords, cap, esc, plural } from './page-words.mjs';

export { ageWords, cap, esc, plural };

// The page's age when opened: stale after an hour, out of date after 26. Runs in the browser too, so it
// uses nothing from outside its own body but ageWords, which the page script also carries.
export function pageAge(generatedAt, now) {
  const at = Date.parse(generatedAt);
  if (Number.isNaN(at)) return { state: 'old', s: null, words: 'at an unknown time' };
  const s = Math.max(0, Math.round((now - at) / 1000));
  return { state: s > 26 * 3600 ? 'old' : s > 3600 ? 'stale' : 'fresh', s, words: ageWords(s, true) };
}

// The one banner under the tabs, worst first: a failed build (while that failure is under an hour old at
// `now`), then out of date, then late. `since` is the build's day and time, `clock` its time alone,
// `failed` { at, ts, why } as failureNote words it, and `sups` each repo's supervisor heartbeat as of the
// build, { repo, as_of, clock }: late names the supervisors not heard from for over an hour, and only
// them. Empty while the page is fresh. Runs in the browser too, so it uses nothing but esc from outside.
export function bannerHtml(age, since, failed, now, sups, clock) {
  const act = (w) => `<span class="ba muted">Press <kbd>v</kbd> in desk-q to ${w}</span>`;
  const warn = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"></path><path d="M12 9v4M12 17h.01"></path></svg>';
  if (failed && now - Date.parse(failed.ts) <= 3600 * 1000) {
    const why = String(failed.why ?? '');
    return `<div role="status" class="banner warn">${warn}<span>Levers couldn’t update at ${esc(failed.at)}: ${esc(why.charAt(0).toLowerCase() + why.slice(1))} You’re seeing the build from ${clock || since}.</span>${act('try again')}</div>`;
  }
  if (age.state === 'old') {
    return `<div role="alert" class="banner crit"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M12 8v4M12 16h.01"></path></svg><span>These numbers are out of date. Nothing has rebuilt Levers since ${since}.</span>${act('rebuild it')}</div>`;
  }
  if (age.state === 'stale') {
    const late = (sups || []).filter((x) => x.as_of && now - Date.parse(x.as_of) > 3600 * 1000);
    const names = late.map((x) => esc(x.repo));
    const who = names.length > 1 ? `The supervisors in ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} haven’t` : 'The supervisor in ' + names[0] + ' hasn’t';
    const text = late.length ? `Built ${age.words}. ${who} checked in since ${esc(late[0].clock)}, so these numbers may be behind.` : `Built ${age.words}, so these numbers may be behind.`;
    return `<div role="status" class="banner warn">${warn}<span>${text}</span>${act('rebuild it')}</div>`;
  }
  return '';
}

// ---- small formatters ---------------------------------------------------------------------------------
const DASH = '—';
const MINUS = '−';
const basename = (p) => String(p ?? '').split('/').pop();
const usd = (x) => (x == null ? DASH : `$${x.toFixed(2)}`);
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
const idPart = (s) => String(s ?? '').replace(/[^A-Za-z0-9_-]/g, '-');

const formats = new Map();
const fmt = (tz, opts) => {
  const key = `${tz}|${JSON.stringify(opts)}`;
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...opts }));
  return formats.get(key);
};
const clock = (iso, tz) => fmt(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const dayMonth = (iso, tz) => fmt(tz, { day: 'numeric', month: 'short' }).format(new Date(iso));
const when = (iso, tz) => `${dayMonth(iso, tz)}, ${clock(iso, tz)}`;
const since = (iso, tz) => `${fmt(tz, { weekday: 'short' }).format(new Date(iso))} ${when(iso, tz)}`;
// A calendar day key (YYYY-MM-DD) as "6 Nov".
export const dayLabel = (k) => dayMonth(`${k}T12:00:00Z`, 'UTC');
const dayLong = (k) => fmt('UTC', { weekday: 'long', day: 'numeric', month: 'short' }).format(new Date(`${k}T12:00:00Z`)).replace(/^(\w+) /, '$1, ');
const isoWeek = (k) => {
  const d = new Date(`${k}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - jan4) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1].slice(0, 3)} ${m.slice(0, 4)}`; // cut-ok: a month key

// ---- the metrics, as the pages title and format them ----------------------------------------------------
// `less` and `more` word a figure below and above before levers; every metric is lower-is-better.
export const MET = Object.freeze({
  cost: { title: 'Cost per ticket', short: 'cost', v: (x) => `$${x.toFixed(2)}`, axis: (v, dp) => `$${v.toFixed(dp)}`, scale: 1, less: 'less', more: 'more', missing: 'a cost' },
  time: { title: 'Time per ticket', short: 'time', v: (x) => `${x.toFixed(1)}h`, axis: (v, dp) => `${v.toFixed(dp)}h`, scale: 1, less: 'faster', more: 'slower', sub: 'median, first start to merge', missing: 'a first-start time' },
  tokens: { title: 'Tokens per ticket', short: 'tokens', v: (x) => `${x.toFixed(1)}M`, axis: (v, dp) => `${v.toFixed(dp)}M`, scale: 1e-6, less: 'fewer', more: 'more', sub: 'input tokens including cache reads', missing: 'a token count' },
  fixes: { title: 'Fix tries per ticket', short: 'fix tries', v: (x) => x.toFixed(2), axis: (v, dp) => v.toFixed(dp), scale: 1, less: 'fewer', more: 'more', minStep: 0.05, missing: 'a fix-try count' },
  prompts: { title: 'Permission prompts per start', short: 'permission prompts', v: (x) => x.toFixed(2), axis: (v, dp) => v.toFixed(dp), scale: 1, less: 'fewer', more: 'more', missing: 'a prompt count' },
});
export const TILES = ['cost', 'tokens', 'time', 'fixes'];
const TREND_ORDER = ['cost', 'time', 'tokens', 'fixes', 'prompts'];
const scaled = (m, v) => (v == null ? null : v * m.scale);
const limitOf = (metric) => metric.limit?.value ?? null;
export const figure = (key, v) => (v == null ? DASH : MET[key].v(scaled(MET[key], v)));

// Which side of its line a metric is on to date: over or under its limit where it has one, else over,
// under or the same as before levers, within 1% of which it is the same. -> 'over' | 'under' | 'same' | null
export function sideOf(metric) {
  const c = metric?.callouts ?? {};
  const limit = limitOf(metric ?? {});
  if (limit != null && c.to_date != null) return c.to_date > limit ? 'over' : 'under';
  const pct = c.to_date_vs_before_pct;
  if (pct == null) return null;
  return Math.abs(pct) < 1 ? 'same' : pct < 0 ? 'under' : 'over';
}

// How a metric stands since desk started recording: over its limit, or better, worse or the same as
// before levers. -> { cls, mark, words, over }
function standing(key, metric) {
  const m = MET[key];
  const limit = limitOf(metric);
  const side = sideOf(metric);
  if (limit != null && metric.callouts?.to_date != null) {
    return side === 'over' ? { cls: 's-fail', mark: '✕', words: `Over the ${limit.toFixed(2)} limit`, over: true } : { cls: 's-done', words: `Under the ${limit.toFixed(2)} limit` };
  }
  if (side == null) return { cls: 's-grey', words: 'No comparison yet' };
  if (side === 'same') return { cls: 's-grey', words: 'About the same as before levers' };
  const pct = metric.callouts.to_date_vs_before_pct;
  return side === 'under' ? { cls: 's-done', words: `${Math.round(-pct)}% ${m.less} than before levers` } : { cls: 's-fail', mark: '✕', words: `${Math.round(pct)}% ${m.more} than before levers` };
}
const statusHtml = (s) => `<span class="st ${s.cls}">${s.mark ? `<span class="g">${s.mark}</span>` : '<span class="dot"></span>'}${esc(s.words)}</span>`;

// Why a figure desk does not have is missing, as a tile says it: its short status and the line under it.
function missingWords(key, reason) {
  const r = String(reason ?? '');
  if (/^tickets merged, none/.test(r)) return ['Not recorded', `None of these tickets has ${MET[key].missing} recorded, so desk shows none rather than a guess.`];
  if (/every one left out/.test(r)) return ['Not recorded', 'Every one of these tickets was left out of the figures, so desk shows none rather than a wrong one.'];
  if (/^no tickets merged/.test(r)) return ['No number yet', 'No ticket has merged since desk started recording.'];
  return ['No number yet', r ? `${cap(r)}.` : 'desk has no figure for this yet.'];
}

// Why a metric leaves tickets out, by the reason the view counts them under: what follows "3 tickets".
const CLOUD_UNREAD = 'that ran in the cloud with no usage captured';
const LEFT_OUT = Object.freeze({
  cost: { cost_incomplete: 'whose cost desk couldn’t read in full', cloud_no_cost: 'that ran in the cloud, which reports no cost', 'cloud usage missing': CLOUD_UNREAD, cost_not_recorded: 'with no cost recorded' },
  tokens: { cost_incomplete: 'whose runs desk couldn’t read in full', 'cloud usage missing': CLOUD_UNREAD, cost_not_recorded: 'with no runs recorded' },
  time: { no_start: 'with no recorded start' },
  prompts: { no_start: 'with no recorded start' },
  fixes: { fix_tries_not_recorded: 'whose fix tries weren’t kept' },
});
// "3 of 40 tickets: 2 with no cost recorded; 1 that ran…", or null where a metric counts every ticket.
function leftOutWords(key, metric) {
  const x = metric?.excluded;
  if (!x?.total) return null;
  const by = Object.entries(x.by_reason).sort((a, b) => b[1] - a[1]).map(([why, n]) => `${n} ${LEFT_OUT[key]?.[why] ?? 'with no figure recorded'}`);
  return `${x.total} of ${plural(x.of, 'ticket')}: ${by.join('; ')}`;
}

// ---- notes for a slice's read errors --------------------------------------------------------------------
function errorNote(e) {
  const what = e.line ? `Couldn’t read line ${esc(e.line)} of <span class="mono">${esc(basename(e.file))}</span>` : `Couldn’t read <span class="mono">${esc(basename(e.file))}</span>`;
  return `<div role="status" class="inote warn-note"><span>${what}, so what it holds is left out here. Everything else on this page is shown.<span class="note-path mono">${esc(e.file)}${e.message ? `: ${esc(e.message)}` : ''}</span></span></div>`;
}
const notes = (...ps) => ps.flatMap((p) => p?.errors ?? []).map(errorNote).join('');

// ---- the chart, as inline SVG -----------------------------------------------------------------------------
const isLever = (i) => LEVER_KINDS.includes(i.kind);
function nice(lo, hi, minStep) {
  const span = hi - lo;
  const raw = Math.max(span / 4, minStep || 0) || Math.max(Math.abs(hi) / 4, 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const st = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((s) => s >= raw);
  return { lo: Math.floor(lo / st) * st, hi: Math.ceil(hi / st) * st, st };
}
const decimals = (st) => (String(Number(st.toFixed(6))).split('.')[1] ?? '').length;
const f1 = (v) => v.toFixed(1);

// What one marker item says, in a line of at most 100 characters (clip): a lever's change or a
// change-log entry. Trends repeats each marker on every chart, so its words are kept short.
const itemTitle = (i) => clip(itemWords(i), 100);
function itemWords(i) {
  if (isLever(i)) return `${changeWhat(i)}${i.wording ? `: ${i.wording}` : ''}`;
  if (i.kind === 'claude') return claudeTitle(i);
  if (i.kind === 'pr') return i.title ?? (i.pr != null ? `PR #${i.pr}` : 'A merged PR');
  if (i.kind === 'config') return `${cap(String(i.row ?? 'A setting').replace(/^§\S+\s*/, ''))} changed`;
  return cap(i.kind ?? 'change');
}

// Markers on a panel: `list` are the slice's markers for the range, `keys` the panel's point keys and
// `key` the field a marker names its point by. Numbered from 1, oldest first; a marker holding several
// changes reads "<n> +<rest>". -> [{ i, label, lever, m }]
function placeMarkers(list, keys, key) {
  const out = [];
  for (const mk of list ?? []) {
    const { items } = mk;
    if (!items.length) continue;
    const i = keys.indexOf(mk[key]);
    if (i < 0) continue;
    const n = out.length + 1;
    out.push({ i, n, label: mk.count > 1 ? `${n} +${mk.count - 1}` : String(n), lever: items.some(isLever), items, at: mk.at, point: mk[key] });
  }
  return out;
}

// One panel of a chart into `o`: its points between x0 and x1, the hatch over the points before desk's
// first recorded day (labelled with their reason, never drawn as 0), the series with a gap at each other
// missing point, a hollow last point when `sofar`, and its x labels.
function panel(o, { pts, labels, x0, x1, y, every, sofar, marks }) {
  const n = pts.length;
  const dx = (x1 - x0) / n;
  const xAt = (i) => x0 + dx * (i + 0.5);
  o.axes.push({ x0, x1 });
  labels.forEach((l, i) => { if ((n - 1 - i) % every === 0) o.xl.push({ x: xAt(i), s: l }); });
  const before = pts.findIndex((p) => !(p.value == null && /^no data/.test(p.reason ?? '')));
  const pre = before < 0 ? n : before;
  if (pre) {
    o.hatch.push({ x: x0, w: dx * pre });
    o.notes.push({ x: x0 + (dx * pre) / 2, s: pts[0].reason });
  }
  let cur = [];
  pts.forEach((p, i) => {
    if (p.value == null) { if (cur.length) o.segs.push(cur.join(' ')); cur = []; return; }
    const at = `${f1(xAt(i))},${f1(y(p.value))}`;
    cur.push(at);
    o.dots.push({ x: xAt(i), y: y(p.value), hollow: sofar && i === n - 1 });
  });
  if (cur.length) o.segs.push(cur.join(' '));
  for (const mk of marks) o.marks.push({ ...mk, x: xAt(mk.i) });
}

// The chart of `metric` (a trends slice metric) in `range` ('days' or 'wbr'), `w` wide: one panel of
// the 30 days, or the 6 weeks beside the 12 months. `repo` is the one repo it covers, null for every one.
function chartSvg(key, metric, range, { w = 968, h = 220, id = key, repo = null } = {}) {
  const m = MET[key];
  const top = 36;
  const bot = h - (range === 'wbr' ? 44 : 28);
  const x0 = 48;
  const x1 = w - 16;
  const daily = metric.daily ?? [];
  const weekly = metric.weekly ?? [];
  const monthly = metric.monthly ?? [];
  const pts = range === 'days' ? daily : [...weekly, ...monthly];
  const vals = pts.map((p) => scaled(m, p.value)).filter((v) => v != null);
  const base = scaled(m, metric.baseline?.value);
  const limit = scaled(m, limitOf(metric));
  const span = [...vals, ...(base == null ? [] : [base]), ...(limit == null ? [] : [limit])];
  const r = nice(0, span.length ? Math.max(...span) * 1.1 : 1, m.minStep);
  const y = (v) => bot - ((scaled(m, v) - r.lo) / (r.hi - r.lo || 1)) * (bot - top);
  const yv = (v) => bot - ((v - r.lo) / (r.hi - r.lo || 1)) * (bot - top);
  const o = { axes: [], xl: [], hatch: [], notes: [], segs: [], dots: [], marks: [] };
  const mk = metric.markers ?? {};
  const panels = [];
  if (range === 'days') {
    panels.push({ x0, x1 });
    panel(o, { pts: daily, labels: daily.map((p) => dayLabel(p.date)), x0, x1, y, every: 5, sofar: false, marks: placeMarkers(mk.daily, daily.map((p) => p.date), 'date') });
  } else {
    const mid = x0 + (x1 - x0) * 0.44;
    panels.push({ x0, x1: mid - 8, cap: 'Last 6 weeks' }, { x0: mid + 8, x1, cap: `Last 12 months${monthly.length ? ` · ${monthName(monthly[0].month)} to ${monthName(monthly.at(-1).month)}` : ''}` });
    panel(o, { pts: weekly, labels: weekly.map((p) => `W${isoWeek(p.week)}`), x0, x1: mid - 8, y, every: 1, sofar: false, marks: placeMarkers(mk.weekly, weekly.map((p) => p.week), 'week') });
    panel(o, { pts: monthly, labels: monthly.map((p) => MONTHS[Number(p.month.slice(5, 7)) - 1][0]), x0: mid + 8, x1, y, every: 1, sofar: true, marks: placeMarkers(mk.monthly, monthly.map((p) => p.month), 'month') });
  }
  const dp = decimals(r.st);
  const grid = [];
  for (let v = r.lo; v <= r.hi + 1e-9; v += r.st) grid.push(v);
  const pid = `hatch-${idPart(id)}-${range}`;
  const aria = `${m.title}${repo ? ` in ${repo}` : ''}: ${range === 'days' ? 'each of the last 30 days' : 'the last 6 weeks on the left, the last 12 months on the right'}${base == null ? '' : `, against ${m.v(base)} before levers`}${limit == null ? '' : `, with a limit of ${m.v(limit)}`}.${o.marks.length ? ` ${plural(o.marks.length, 'marker')} for changes.` : ''}`;
  const svg = [`<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(aria)}" class="csvg">`,
    `<defs><pattern id="${pid}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="6" class="hatch-line"></rect></pattern></defs>`,
    ...o.hatch.map((b) => `<rect x="${f1(b.x)}" y="${top}" width="${f1(b.w)}" height="${f1(bot - top)}" fill="url(#${pid})" class="hatch"></rect>`),
    ...panels.flatMap((p) => grid.map((v) => `<line x1="${f1(p.x0)}" y1="${f1(yv(v))}" x2="${f1(p.x1)}" y2="${f1(yv(v))}" class="grid"></line>`)),
    ...o.axes.map((a) => `<line x1="${f1(a.x0)}" y1="${f1(bot)}" x2="${f1(a.x1)}" y2="${f1(bot)}" class="axis"></line>`),
    ...(panels.length > 1 ? [`<line x1="${f1((panels[0].x1 + panels[1].x0) / 2)}" y1="${top - 6}" x2="${f1((panels[0].x1 + panels[1].x0) / 2)}" y2="${f1(bot + 30)}" class="divider"></line>`] : []),
    ...grid.map((v) => `<text x="${x0 - 8}" y="${f1(yv(v) + 4)}" text-anchor="end" class="tl">${esc(m.axis(v, dp))}</text>`),
    ...o.xl.map((l) => `<text x="${f1(l.x)}" y="${f1(bot + 16)}" text-anchor="middle" class="tl">${esc(l.s)}</text>`),
    ...panels.filter((p) => p.cap).map((p) => `<text x="${f1(p.x0)}" y="${f1(bot + 34)}" class="tl tcap">${esc(p.cap)}</text>`),
    ...o.notes.map((nt) => `<text x="${f1(nt.x)}" y="${f1((top + bot) / 2)}" text-anchor="middle" class="tl tnote">${esc(nt.s)}</text>`),
    ...(base == null ? [] : panels.map((p) => `<line x1="${f1(p.x0)}" y1="${f1(yv(base))}" x2="${f1(p.x1)}" y2="${f1(yv(base))}" class="base"></line>`)),
    ...(base == null || range !== 'days' ? [] : [`<text x="${f1(x1 - 4)}" y="${f1(yv(base) - 6)}" text-anchor="end" class="tl">before levers ${esc(m.v(base))}</text>`]),
    ...(limit == null ? [] : panels.map((p) => `<line x1="${f1(p.x0)}" y1="${f1(yv(limit))}" x2="${f1(p.x1)}" y2="${f1(yv(limit))}" class="lim"></line>`)),
    ...(limit == null ? [] : [`<text x="${f1(x1 - 4)}" y="${f1(yv(limit) - 6)}" text-anchor="end" class="tl tlim">limit ${esc(m.v(limit))}</text>`]),
    ...o.marks.map((k) => `<line x1="${f1(k.x)}" y1="30" x2="${f1(k.x)}" y2="${f1(bot)}" class="mline"></line>`),
    ...o.segs.map((p) => `<polyline points="${p}" class="now"></polyline>`),
    ...o.dots.map((d) => `<circle cx="${f1(d.x)}" cy="${f1(d.y)}" r="${d.hollow ? 3.5 : 3}" class="${d.hollow ? 'pt sofar' : 'pt'}"></circle>`),
    ...o.marks.map((k) => {
      const wd = Math.max(20, k.label.length * 7 + 8);
      return `<g class="mkg${k.lever ? ' lev' : ''}"><title>${esc(k.items.map(itemTitle).join('\n'))}</title><rect x="${f1(k.x - wd / 2)}" y="10" width="${wd}" height="20" rx="10"></rect><text x="${f1(k.x)}" y="24" text-anchor="middle">${esc(k.label)}</text></g>`;
    }),
    '</svg>'];
  return { svg: svg.join(''), marks: o.marks };
}

// The list of a chart's markers under it: each numbered, its newest change and when.
function markList(marks, range, tz) {
  if (!marks.length) return '';
  const whenOf = (k) => (range === 'wbr' && /^\d{4}-\d{2}-\d{2}$/.test(k.point) ? `W${isoWeek(k.point)} · ${when(k.at, tz)}` : when(k.at, tz));
  return `<div class="mkl">${marks.map((k) => `<a href="changes.html" data-place="mark-${range}-${esc(k.point)}"><span class="mk${k.lever ? ' lev' : ''}">${esc(k.label)}</span><span>${esc(itemTitle(k.items[0]))}${k.items.length > 1 ? ` <span class="muted">and ${plural(k.items.length - 1, 'more change')}</span>` : ''}</span><span class="when">${esc(whenOf(k))}</span></a>`).join('')}</div>`;
}

// The range control every chart on a page follows.
const RANGES = [['days', 'Last 30 days'], ['wbr', '6 weeks · 12 months']];
const rangeControl = (lg) => `<div class="rng${lg ? ' lg' : ''}" role="radiogroup" aria-label="Time range">${RANGES.map(([k, l], i) => `<button type="button" role="radio" data-range="${k}" aria-checked="${i === 0}">${l}</button>`).join('')}</div>`;
// The repo control beside it: every repo, or one alone, each on its own page. Links rather than the range's
// radio buttons, as each opens a page. None where there is only one repo to show.
const trendsFile = (repo) => (repo ? `trends-${repoId(repo)}.html` : 'trends.html');
const repoControl = (repos, repo) => (repos.length < 2 ? '' : `<nav class="rng lg repos" aria-label="Repo">${[null, ...repos]
  .map((r) => `<a href="${esc(trendsFile(r))}" data-place="repo-${esc(r ?? 'all')}"${r === repo ? ' aria-current="page"' : ''}>${esc(r ?? 'All repos')}</a>`).join('')}</nav>`);
const rangeView = (k, html) => `<div data-range-view="${k}"${k === 'days' ? '' : ' hidden'}>${html}</div>`;

// ---- the overview ---------------------------------------------------------------------------------------
// The question a needs-you item asks, as plain text.
function askHead(a) {
  if (!a.lever) return sentence(cap(a.text ?? 'A lever needs your decision'));
  if (!a.turned_off) return `${a.lever} in ${a.repo} needs your decision.`;
  return a.baseline ? `desk set ${a.lever} back to ${a.baseline} in ${a.repo}. Keep it there, or test it again?`
    : `desk turned ${a.lever} off in ${a.repo}. Keep it off, or test it again?`;
}
const leverItems = (items) => (items ?? []).filter((i) => i.kind === 'lever');
const leverFile = (name) => `lever-${idPart(name)}.html`;

// A problem the verdict must not leave out, in words: "fix tries have doubled to 0.30 a ticket, over
// the 0.16 limit", or a breached check.
function problemWords(p) {
  if (p.kind === 'metric') {
    const m = MET[p.metric] ?? { short: String(p.title ?? p.metric).toLowerCase(), v: (x) => String(x), scale: 1 };
    const ratio = p.baseline ? p.value / p.baseline : null;
    const verb = ratio >= 2.95 ? 'have tripled to' : ratio >= 1.95 ? 'have doubled to' : ratio > 1 ? 'have risen to' : 'are at';
    return `${m.short} ${verb} ${m.v(scaled(m, p.value))} a ticket, over the ${m.v(scaled(m, p.limit))} limit`;
  }
  return `the ${checkName(p.name).toLowerCase()} check on ${p.lever}${p.repo ? ` in ${p.repo}` : ''} went over its limit`;
}
const problemBadge = (p) => (p.kind === 'metric' ? `${cap(MET[p.metric]?.short ?? String(p.title ?? p.metric).toLowerCase())} over their limit` : 'A check over its limit');

// The verdict card's badges, its problem link and the sentence naming an unreadable file, which the
// start card shows too.
function verdictBadges(v, waiting) {
  return [...(v.problem ? [`<span class="badge b-fail"><span class="g">✕</span>${esc(problemBadge(v.problem))}</span>`] : []),
    ...(waiting.length ? [`<span class="badge b-needs"><span class="g">◆</span>${waiting.length} need${waiting.length === 1 ? 's' : ''} you</span>`] : [])];
}
const problemLink = (v) => (v.problem?.kind === 'metric' ? `<div class="acts"><a class="btn out sm" href="trends.html">See ${esc(MET[v.problem.metric]?.short ?? 'it')} by day</a></div>` : '');
const brokenWords = (l) => `${l.error?.line ? `Line ${esc(l.error.line)} of ` : ''}<span class="mono">${esc(basename(l.error?.file))}</span> can’t be read. Each page says what it left out.`;

// The overview's verdict: where testing stands in one sentence naming every problem, then the lever
// nearest a decision and how many levers are in each state.
function verdictCard(s) {
  const v = s.verdict;
  const l = s.line ?? {};
  const waiting = leverItems(s.waiting?.items);
  const badges = verdictBadges(v, waiting);
  let head;
  let body = '';
  if (v.state === 'broken') {
    head = 'Some results can’t be read.';
    body = brokenWords(l);
  } else if (v.state === 'today') {
    head = 'Not started yet.';
    body = `${s.status?.baseline ? 'desk has recorded what a ticket costs with no levers on.' : 'desk has no record yet of what a ticket costs with no levers on.'} Testing starts with the next tickets desk admits.`;
  } else {
    const parts = [];
    if (l.cheaper_pct != null && Math.round(Math.abs(l.cheaper_pct)) >= 1) parts.push(`cost ${Math.round(Math.abs(l.cheaper_pct))}% ${l.cheaper_pct >= 0 ? 'less' : 'more'}`);
    if ((l.time === 'faster' || l.time === 'slower') && l.faster_pct != null) parts.push(`finish ${Math.round(Math.abs(l.faster_pct))}% ${l.time}`);
    // The headline uses last week's comparison and the cost tile the to-date one, so each sentence names
    // its own period: a metric over its limit says which figure broke it, and a breached check is a
    // status with no period, never joined to last week's sentence.
    const good = parts.length ? `Last week, tickets ${parts.join(' and ')} than before levers` : null;
    const p = v.problem;
    const bad = !p ? null : p.kind === 'metric' ? `${p.over === 'to_date' ? 'to date' : 'last week'}, ${problemWords(p)}` : problemWords(p);
    // With nothing to name, the headline says why: no merge yet, merges with no cost to read, a trial
    // too early to tell, or costs within 1% of before levers. Merges are read from the cost tile, never
    // from the missing figures: a null cost whose reason says tickets merged is still a merge.
    const cost = s.tiles?.cost;
    const costWhy = String(cost?.reasons?.to_date ?? '');
    const merged = cost?.callouts?.to_date != null || /^tickets merged/.test(costWhy);
    const none = !merged ? 'No ticket has merged since desk started recording, so there is nothing to compare yet.'
      : cost?.callouts?.to_date == null ? `Tickets have merged, but ${/every one left out/.test(costWhy) ? 'every one was left out of the cost figures' : 'none has its cost recorded'}, so there is nothing to compare yet.`
      : l.state !== 'early' && l.cheaper_pct != null ? 'Last week, tickets cost about what they did before levers.' : 'Too early to tell.';
    head = good && bad ? `${good}. ${cap(bad)}.` : good ? `${good}.` : bad ? `${cap(bad)}.` : none;
    const lead = v.lead;
    const leadText = !lead ? '' : lead.hold
      ? `${lead.lever} has enough tickets, ${lead.on} with it on and ${lead.off} with it off, but the latest check held it: ${holdWhy(lead)}`
      : lead.ready
      ? `${lead.lever} is ready to decide: ${plural(lead.on, 'ticket')} with it on, ${lead.off} with it off. desk decides at the next check.`
      : `${lead.lever} is nearest a decision: ${lead.n} of ${lead.min} merged tickets on its smaller side.`;
    const more = v.testing - (lead ? 1 : 0);
    const counts = [
      ...(more > 0 ? [`${more}${lead ? ' more' : ''} ${more === 1 ? 'lever is' : 'levers are'} being tested`] : []),
      ...(v.kept ? [`desk kept ${v.kept}`] : []),
      ...(v.reverted ? [`desk turned ${v.reverted} off`] : []),
      ...(v.pinned ? [`${v.pinned} ${v.pinned === 1 ? 'is' : 'are'} on by hand`] : []),
    ];
    body = `${esc(leadText)}${counts.length ? ` ${esc(sentence(cap(andList(counts))))}` : ''}`.trim();
  }
  return `<section class="verdict" aria-labelledby="vh">${badges.length ? `<div class="top">${badges.join('')}</div>` : ''}<h2 id="vh">${esc(head)}</h2>${body ? `<p>${body}</p>` : ''}${asksList(waiting, s.tz)}${problemLink(v)}</section>`;
}
// Why the latest check held a lever whose arms are both past the minimum, as a sentence's end.
const holdWhy = (x) => sentence(x.hold.reason ?? 'no reason was recorded');

// What desk's latest check found for card `a` (levers-view.mjs latestCheck), a line each: the check itself,
// then each arm of a lever testing more than two. The check's reason is left to the arm it is about only where
// it is that arm's own and nothing more: a hold can quote an arm's reason inside its own. -> [{ head, text }]
const RESULT = Object.freeze({ hold: 'Held', adopt: 'Kept', settle: 'Settled', revert: 'Turned off' });
export function checkLines(a, tz) {
  const arms = a.arms ?? [];
  const why = (reason) => (reason ? ` ${sentence(cap(reason))}` : '');
  const c = a.check;
  const baseline = arms.find((x) => x.baseline)?.arm;
  const armsOwn = c && arms.some((x) => x.reason && c.reason === `${x.arm} against ${baseline}: ${x.reason}`);
  return [
    ...(c ? [{ head: `Latest check, ${dayMonth(c.at, tz)}`, text: `${RESULT[c.decision] ?? 'No decision recorded'}.${why(armsOwn ? null : c.reason)}` }] : []),
    ...arms.map((x) => ({ head: x.arm, text: x.baseline ? 'The baseline the other arms are measured against.'
      : x.decision ? `${DECISION[x.decision] ?? cap(x.decision)}, ${dayMonth(x.at, tz)}.${why(x.reason)}` : 'No result yet.' })),
  ];
}
const checksHtml = (a, tz) => {
  const lines = checkLines(a, tz);
  return lines.length ? `<ul class="checks">${lines.map((l) => `<li><span class="b5">${esc(l.head)}:</span> ${esc(l.text)}</li>`).join('')}</ul>` : '';
};

// One card per lever or pair waiting on Ben, with the commands that decide it and its latest check;
// "Nothing needs you" once.
function asksList(waiting, tz) {
  return waiting.length
    ? `<ul class="asks">${waiting.map((a) => {
      const page = a.lever ?? a.levers?.[0];
      const cmds = a.choices?.length ? a.choices.map((c) => `<code class="mono">${esc(c.command)}</code>`).join(' or ') : `<code class="mono">${esc(a.command)}</code>`;
      const open = a.asks?.length > 1 ? ` ${a.asks.length} questions are open on it.` : '';
      return `<li><span class="g s-needs">◆</span><div>${esc(askHead(a))}${open} Run ${cmds} to decide.${page ? ` <a class="lnk" href="${leverFile(page)}#${decideId({ ...a, lever: page })}">See ${esc(a.lever ?? andList(a.levers))}</a>` : ''}${checksHtml(a, tz)}</div></li>`;
    }).join('')}</ul>`
    : '<p class="note">Nothing needs you.</p>';
}

// The Overview while no repo is on auto: no trial is running anywhere, so it leads with the one setting
// that starts one and the line of each repo's config to change, keeping any problem the verdict names.
const rowWords = (r) => (r.row === 'pinned' ? `its row names ${andList(r.pinned)}, so ${r.pinned.length === 1 ? 'that lever is' : 'those are'} on for every ticket`
  : r.row === 'none' ? 'its row reads none' : r.row === 'missing' ? 'it has no Phase 0 levers row' : 'its row can’t be read');
function startCard(s, repos) {
  const v = s.verdict;
  const waiting = leverItems(s.waiting?.items);
  const badges = verdictBadges(v, waiting);
  const names = andList(repos.map((r) => r.name));
  const rows = andList(repos.map((r) => `<span class="mono">${esc(tilde(r.row_at ?? r.config))}</span>`));
  const each = repos.map((r) => `<li><span>${esc(r.name)}: ${esc(rowWords(r))}.</span></li>`).join('');
  const problem = v.problem ? `<p>${esc(cap(problemWords(v.problem)))}.</p>` : '';
  const broken = v.state === 'broken' ? `<p>${brokenWords(s.line ?? {})}</p>` : '';
  return `<section class="verdict" aria-labelledby="vh">${badges.length ? `<div class="top">${badges.join('')}</div>` : ''}<h2 id="vh">No lever trial is running in ${esc(names)}: trials start once a repo’s Phase 0 levers row (config §3b) names auto, at ${rows}.</h2>`
    + `${problem}${broken}<p>With auto, desk tests the levers the row doesn’t name on half of new tickets, and any it names stay on for every ticket.</p><ul class="asks">${each}</ul>${asksList(waiting, s.tz)}${problemLink(v)}</section>`;
}

const INFO_ICON = '<svg class="ic muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4M12 8h.01"></path></svg>';
// What the figures read with no trial running: every merged ticket desk has, any lever pinned by hand
// on for all of them, and the tickets cost and tokens each leave out.
function measuredNote(m, tiles) {
  if (!m) return '';
  const by = new Map();
  for (const p of m.pinned ?? []) by.set(p.lever, [...(by.get(p.lever) ?? []), p.repo]);
  const pinned = [...by].map(([lever, repos]) => `${lever} on by hand in ${andList(repos)}`);
  const words = [`Not a trial: these figures are every ticket merged in the last ${m.days} days${pinned.length ? `, with ${andList(pinned)}` : ''}.`,
    ...['cost', 'tokens'].map((k) => [k, leftOutWords(k, tiles?.[k])]).filter(([, w]) => w).map(([k, w]) => `${MET[k].title} leaves out ${w}.`)];
  return `<div class="inote">${INFO_ICON}<span>${esc(words.join(' '))}</span></div>`;
}

// data-place names a link or fold whose words carry a live figure, so the Desk window gives focus back to it
// (desk/ui/src/history.jsx).
function tileHtml(key, metric) {
  const m = MET[key];
  const c = metric?.callouts ?? {};
  if (!metric || c.to_date == null) {
    const [st, why] = missingWords(key, metric?.reasons?.to_date);
    return `<a class="card tile" href="trends.html" data-place="tile-${key}"><span class="lb">${esc(m.title)}</span><span class="v muted">${DASH}</span><span class="st s-grey">${esc(st)}</span><span class="cmp">${esc(why)}</span></a>`;
  }
  const s = standing(key, metric);
  const base = metric.baseline?.value;
  const parts = [key === 'tokens' ? cap(m.sub) : null, `Before levers ${figure(key, base)}`, ...(c.last_week == null ? [] : [`last week ${figure(key, c.last_week)}`]),
    key === 'time' ? m.sub : metric.counts?.to_date != null && metric.first_recorded ? `${plural(metric.counts.to_date, 'ticket')} since ${dayLabel(metric.first_recorded)}${metric.excluded?.total ? `, ${metric.excluded.total} left out` : ''}` : null].filter(Boolean);
  return `<a class="card tile${s.over ? ' bad' : ''}" href="trends.html" data-place="tile-${key}"><span class="lb">${esc(m.title)}</span><span class="v${s.over ? ' s-fail' : ''}">${esc(figure(key, c.to_date))}</span>${statusHtml(s)}<span class="cmp">${esc(parts.join(' · '))}</span></a>`;
}

// One change as a row of the Overview's last five: its kind, when, title and before-and-after so far.
const KIND_LABEL = Object.freeze({ pr: 'PR', settings: 'Settings', claude: 'Claude version', lever: 'Lever' });
function effectWords(e, page, nowMs) {
  if (e.kind === 'settings') return 'Show which';
  if (e.kind === 'lever') return e.lever ? 'See the lever' : '';
  const a = e.after;
  const b = e.before;
  const days = page?.window_days ?? 7;
  if (a?.final_on) {
    const done = Math.max(0, Math.min(days, Math.floor((nowMs - Date.parse(e.at)) / DAY_MS)));
    return a.median_usd == null ? `${DASH} after · ${done} of ${days} days so far` : `${usd(a.median_usd)} after · ${done} of ${days} days so far`;
  }
  if (a?.median_usd != null && b?.median_usd) return `${usd(a.median_usd)} after, ${usd(b.median_usd)} before`;
  return `${DASH} after`;
}
const changeHref = (page, id) => `${changesFile(page)}#change-${id}`;
const changesFile = (n) => (n === 1 ? 'changes.html' : `changes-${n}.html`);

function lastChanges(pages, tz, nowMs) {
  const all = pages.flatMap((p) => p.days.flatMap((d) => d.entries.map((e) => ({ e, p }))));
  const five = all.slice(0, 5); // cut-ok: a list
  const list = five.length
    ? `<div class="card list">${five.map(({ e, p }) => `<a class="li" href="${changeHref(p.page, e.id)}" data-place="change-${esc(e.id)}"><span class="kind">${esc(KIND_LABEL[e.kind] ?? 'Change')}</span><span class="w">${esc(when(e.at, tz))}</span><span class="t" title="${esc(clip(e.title))}">${esc(clip(e.title))}</span><span class="ef">${esc(effectWords(e, p, nowMs))}</span></a>`).join('')}</div>`
    : '<div class="card list"><p class="li-empty muted">Nothing has changed how desk works in the last 7 days.</p></div>';
  return `<section aria-labelledby="lc"><div class="sec-h"><h2 id="lc">Last 5 changes</h2><span class="sub">all kinds, newest first</span><a class="lnk end" href="changes.html">All changes in the last 7 days</a></div>${list}</section>`;
}

const howDesk = () => {
  const low = DECISION_RULE.min_per_arm['low-risk'];
  const high = DECISION_RULE.min_per_arm['quality-risk'];
  return `<details class="fold" id="how-h"><summary><svg class="ic sm muted chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"></path></svg><span class="t">How desk decides</span><span class="hd">Half of new tickets get a lever, half don’t, until each side has ${low}.</span><span class="cue"><span class="fold-show">Show</span><span class="fold-hide">Hide</span></span></summary>`
    + `<div class="fb">A lever being tested is on for half of new tickets and off for the other half. Once ${low} tickets on each side have finished (${high} for levers that touch review), desk keeps the lever only if those tickets cost less and pass the repo’s Lever time test, and nothing else got worse: tickets accepted, fix tries, failed CI runs, serious review findings, problems after merge and hours parked. If any of those gets worse, desk turns the lever off. A check with no estimate yet never turns a lever off.</div></details>`;
};

function overviewBody(s, changes, view, nowMs) {
  const tz = s.tz;
  const repos = view.repos ?? [];
  const start = repos.length && !repos.some((r) => r.row === 'auto');
  const tiles = `<div class="tiles">${TILES.map((k) => tileHtml(k, s.tiles?.[k])).join('')}</div>`;
  let chart = '';
  if (s.chart) {
    const by = s.chart.keyed_by === 'merged_at' ? 'by the day each ticket merged' : 'each day';
    const views = RANGES.map(([k]) => {
      const c = chartSvg('cost', s.chart, k, { id: 'overview' });
      return rangeView(k, `${c.svg}<div class="legend"><span><i class="sw"></i>Cost per ticket</span><span><i class="sw before"></i>Before levers</span><span><span class="mk lev">1</span>A lever changed</span><span><span class="mk">2</span>Claude Code updated</span>${k === 'wbr' ? '<span><i class="sw sofar"></i>So far</span>' : ''}<span><i class="sw nodata"></i>No data</span><span class="note end">${k === 'days' ? 'PRs and settings changes are on the Changes page, not here.' : 'Claude Code updates and PRs are marked in Last 30 days.'}</span></div>${markList(c.marks, k, tz)}`);
    }).join('');
    chart = `<section class="card chart" aria-labelledby="ch1"><div class="ch"><h3 id="ch1">Cost per ticket</h3><span class="sub">${esc(by)}</span><span class="end"></span>${rangeControl(false)}<a class="lnk" href="trends.html">All trends</a></div>${views}</section>`;
  }
  // With no repo on auto the setting that starts a trial is the first line, above any note.
  const lead = start ? `${startCard(s, repos)}${notes(s.status, s.trends, s.change_log)}` : `${notes(s.status, s.trends, s.change_log)}${verdictCard(s)}`;
  return `${lead}${measuredNote(s.trends?.measured, s.tiles)}${tiles}${chart}${lastChanges(changes, tz, nowMs)}${howDesk()}`;
}

// ---- the levers table -----------------------------------------------------------------------------------
const WHAT = Object.freeze({
  preflight: 'Checks a ticket before a worker starts on it.',
  wrappers: 'Runs common commands through approved wrappers, so workers hit fewer permission prompts.',
  memory: 'Starts workers with a short digest, so they read less.',
  'failure-class': 'Sorts a failed CI run by kind before the fix try.',
  'review-reuse': 'Carries an earlier review over to a rebased PR instead of reviewing it again.',
  codex: 'Adds a Codex reviewer to each review.',
  effort: 'Changes the reasoning effort workers run at.',
  'finder-model': 'Runs the review’s Claude finders on another model.',
  'worker-model': 'Runs a ticket’s workers on another model.',
  'text-model': 'Writes a ticket’s PR and ticket comment on another model.',
  'rereview-seats': 'Re-reviews with correctness, security, requirements, Codex and any seat with an open finding.',
  'command-chaining': 'Has workers run steps that follow on from each other, such as commit then push, in one command.',
  meter: 'Shows a worker its turns, context, cost and time so far after each tool call.',
  'question-handling': 'Changes how a worker handles a question before it parks.',
  'handoff-threshold': 'Hands a long session to a fresh worker once it reaches a set size.',
  'start-text': 'Starts a resumed worker with only the desk text it needs.',
  ledger: 'Records every queue change in a ticket log beside queue.json.',
  'liveness-lock-aware': 'Stops flagging a worker as not progressing while it only waits on its tests.',
  'progress-budget': 'Gives a ticket fix tries while each one makes progress, up to six.',
  'triage-model': 'Picks a ticket’s lane on another model, one ticket in five checked on the usual one.',
  'admission-model': 'Asks Codex whether a ticket fits the code and repeats earlier work, beside the usual model or in its place.',
});
const sampled = (c) => c.n !== undefined || c.min !== undefined;
// The day a lever went off, from its recorded turn-off time alone: the date of the evaluation that read it
// later is not when it went off, so with none recorded there is no date.
const offDate = (c, tz) => (c.turned_off_at ? dayMonth(c.turned_off_at, tz) : null);

// One lever's standing from its cells (enrolled repos only) and the levers waiting on Ben: its group,
// its main cell (kept first, then the largest sample), whether it waits on him, and, with both sides past
// the minimum, why the latest check held it (`hold`) or that it is ready to decide.
function leverRow(l, waiting) {
  const cells = l.cells ?? [];
  const evald = cells.filter(sampled);
  const needs = waiting.some((w) => w.lever === l.lever);
  const group = evald.some((c) => TESTING_STATES.includes(c.state)) ? 'testing'
    : evald.some((c) => KEPT.includes(c.state)) ? 'kept'
      : cells.some((c) => c.state === 'pinned') ? 'pinned'
        : cells.length && cells.every((c) => c.state === 'error') ? 'error' : 'off';
  const pick = group === 'testing' ? evald.filter((c) => TESTING_STATES.includes(c.state)) : evald;
  const main = [...pick].sort((a, b) => (KEPT.includes(b.state) - KEPT.includes(a.state)) || ((b.n ?? -1) - (a.n ?? -1)))[0] ?? null;
  const hold = (group === 'testing' && main?.hold) || null;
  return { lever: l.lever, layer: l.layer, min: l.min, cells, group, main, needs, hold, ready: group === 'testing' && !hold && main?.n != null && main.min != null && main.n >= main.min };
}

// The cells of the repos where a lever is eligible but draws no ticket, and whether that is all its
// standing: it is neither on, tested nor turned off by desk in any repo.
const eligibleCells = (r) => r.cells.filter((c) => c.state === 'eligible');
const onlyEligible = (r) => r.group === 'off' && eligibleCells(r).length > 0 && !r.cells.some((c) => c.turned_off_at);
const eligibleNote = (r) => eligibleCells(r).map((c) => sentence(cap(c.note))).join(' ');
// `text` on a lever's standing, then the repos where it is eligible but draws no ticket.
const withEligible = (r, text) => [text, eligibleNote(r)].filter(Boolean).join(' ');

// Each standing's badge: its class and its word, with `more` after the word.
const BADGE = Object.freeze({ testing: ['b-run', 'Being tested'], kept: ['b-done', 'Kept'], by_hand: ['b-out', 'On by hand'], error: ['b-grey', 'Couldn’t read'], off: ['b-grey', 'Off'] });
const badge = (is, more = '') => `<span class="badge ${BADGE[is][0]}">${esc(BADGE[is][1] + more)}</span>`;
const NEEDS_BADGE = '<span class="badge b-needs"><span class="g">◆</span>Needs a look</span>';

function statusBadges(r, tz) {
  const b = [];
  if (r.group === 'testing') b.push(r.ready ? '<span class="badge b-out"><span class="dot run"></span>Ready to decide</span>' : badge('testing', r.hold ? ' · held' : ''));
  else if (r.group === 'kept') b.push(badge('kept', r.main?.as_of ? ` · ${dayMonth(r.main.as_of, tz)}` : ''));
  else if (r.group === 'pinned') b.push(badge('by_hand'));
  else if (r.group === 'error') b.push(badge('error'));
  else if (!onlyEligible(r)) {
    const d = r.cells.map((c) => offDate(c, tz)).find(Boolean);
    b.push(badge('off', ` · ${d ?? (r.cells.some(sampled) ? 'not tested now' : 'never tested')}`));
  }
  const eligible = eligibleCells(r);
  if (eligible.length) b.push(`<span class="badge b-grey">${esc(cap(eligible[0].status))}${onlyEligible(r) ? '' : ` in ${esc(andList(eligible.map((c) => c.repo)))}`}</span>`);
  // Eligible in a repo only for the tickets its Worker location's local share keeps on this computer.
  const share = r.cells.map((c) => c.share_only).find(Boolean);
  if (share) b.push(`<span class="badge b-grey">${esc(cap(share))}</span>`);
  if (r.needs) b.push(NEEDS_BADGE);
  return b.join('');
}

// The tickets column: on and off so far against the minimum each side needs, or why there are none.
function ticketsCell(r) {
  const c = r.main;
  if (r.group === 'pinned') return '<span class="muted">Every ticket</span>';
  if (!c || c.on == null || c.off == null) return `<span class="muted">${DASH}</span>`;
  const pct = c.n != null && c.min ? Math.min(100, Math.round((c.n / c.min) * 1000) / 10) : 0;
  const off = r.group !== 'testing' && r.group !== 'kept';
  return `<div class="num b5">${c.on} on · ${c.off} off</div><div class="prog"><span class="bar"><i class="${off ? 'grey' : r.group === 'kept' ? 'ok' : 'run'}" style="width:${off ? 100 : pct}%"></i></span><span class="note">${c.state === 'eligible' ? esc(c.status) : off ? 'until it went off' : `needs ${c.min ?? DASH} each`}</span></div>`;
}

// What desk sees so far, in a sentence from the main cell, and any value the draw holds back.
function seesWords(r) {
  const held = r.cells.map((x) => x.held?.why).filter(Boolean);
  const base = onlyEligible(r) ? eligibleNote(r) : withEligible(r, seesBase(r));
  return held.length ? `${base} ${sentence(cap(held.join('; ')))}` : base;
}
function seesBase(r) {
  const c = r.main;
  const reg = REGISTRY[r.lever];
  if (r.group === 'pinned') return 'On for every ticket, so desk shows before and after, not a test.';
  if (r.group === 'error') { const e = r.cells.find((x) => x.error)?.error; return `Couldn’t read ${basename(e?.file)}${e?.line ? ` line ${e.line}` : ''}.`; }
  const cheaper = c?.cost?.ratio != null ? Math.round((1 - c.cost.ratio) * 100) : null;
  const faster = c?.time?.ratio != null ? Math.round((1 - c.time.ratio) * 100) : null;
  const so = [...(cheaper ? [`${Math.abs(cheaper)}% ${cheaper > 0 ? 'cheaper' : 'dearer'}`] : []), ...(faster ? [`${Math.abs(faster)}% ${faster > 0 ? 'faster' : 'slower'}`] : [])];
  if (r.group === 'testing') {
    if (r.ready || r.hold) return `Both sides have enough.${so.length ? ` So far ${so.join(' and ')} with it on.` : ''} ${r.hold ? `The latest check held it: ${holdWhy(r)}` : 'desk decides at the next check.'}`;
    const side = c.on != null && c.off != null ? (c.on <= c.off ? 'with it on' : 'with it off') : 'on the smaller side';
    return c.n == null ? `Too early: the sample isn’t recorded yet, and it needs ${c.min ?? DASH}.` : `Too early: ${c.n} of ${c.min} merged tickets ${side}.`;
  }
  if (r.group === 'kept') return `Kept${c?.repo ? ` in ${c.repo}` : ''}.${so.length ? ` ${cap(so.join(' and '))} with it on.` : ''}`;
  const reason = r.cells.map((x) => x.reason).find(Boolean);
  if (r.cells.some(sampled) && reason) return sentence(cap(reason));
  if (reg && !reg.trialled) return reg.layer === 'quality-risk' ? 'Tested one at a time with blind reviews, once desk starts trialling it.' : isValued(reg) ? `Not trialled: on only where levers decide sets it to ${reg.values.join(', ')} in a repo.` : 'Not trialled: on only where a repo’s levers row names it.';
  const inel = r.cells.filter((x) => x.state === 'ineligible');
  if (inel.length) return sentence(cap(inel.map((x) => x.note ?? x.why).join('. ')));
  return 'Not tested yet.';
}

const GROUPS = Object.freeze([
  ['testing', 'Being tested', 'No lever is being tested yet. Testing starts with the next tickets desk admits in a repo set to auto.'],
  ['kept', 'Kept', 'No lever has been kept yet. desk keeps one once it has enough tickets and they cost less with nothing worse.'],
  ['off', 'Off', 'No lever is off.'],
  ['pinned', 'On by hand', null],
]);
const CHEVRON = '<svg class="ic sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"></path></svg>';

function enrolNote(notEnrolled, repos) {
  if (!notEnrolled.length) return '';
  const inNames = repos.filter((r) => !notEnrolled.some((n) => n.repo === r.name)).map((r) => r.name);
  const out = andList(notEnrolled.map((n) => n.repo));
  const lead = inNames.length === 1 ? `Only ${inNames[0]} is enrolled. ` : inNames.length ? `${andList(inNames)} are enrolled. ` : '';
  const tail = inNames.length ? `, so every number here comes from ${andList(inNames)} tickets.` : '.';
  return `<div class="inote">${INFO_ICON}<span>${esc(lead)}${esc(out)} ${notEnrolled.length === 1 ? 'has' : 'have'} levers set to none or not set${esc(tail)}</span></div>`;
}

function leversBody(s, view) {
  const tz = s.tz;
  const waiting = leverItems(view.panels.waiting?.items);
  const rows = (s.levers ?? []).map((l) => leverRow(l, waiting));
  const row = (r) => `<tr${r.ready ? ' class="hot"' : ''} data-lever="${esc(r.lever)}"><td class="lcell"><a class="lname" href="${leverFile(r.lever)}">${esc(r.lever)}</a>${WHAT[r.lever] ? `<div class="note">${esc(WHAT[r.lever])}</div>` : ''}</td>`
    + `<td><div class="badges">${statusBadges(r, tz)}</div></td><td>${ticketsCell(r)}</td><td class="${r.group === 'testing' && !r.ready && !r.hold ? 'muted' : ''}">${esc(seesWords(r))}</td>`
    + `<td class="chev"><a href="${leverFile(r.lever)}" tabindex="-1" aria-hidden="true">${CHEVRON}</a></td></tr>`;
  const groups = GROUPS.map(([g, label, empty]) => {
    const mine = rows.filter((r) => (g === 'off' ? r.group === 'off' || r.group === 'error' : r.group === g));
    if (!mine.length && empty == null) return '';
    return `<tr class="grp"><th colspan="5" scope="rowgroup">${label} <span class="muted n4">· ${mine.length}</span></th></tr>${mine.length ? mine.map(row).join('') : `<tr><td colspan="5" class="muted">${esc(empty)}</td></tr>`}`;
  }).join('');
  const stale = s.board?.state === 'stale' && s.board.age ? `<div role="status" class="inote warn-note"><span>No new results for ${esc(String(s.board.age.words).replace(/ ago$/, ''))}. These are from ${esc(since(s.board.age.as_of, tz))}.</span></div>` : '';
  return `${notes(s.status, s.board)}${stale}${enrolNote(s.not_enrolled ?? [], view.repos ?? [])}`
    + '<div class="tbox"><table class="ltable"><thead><tr><th scope="col" class="c-lever">Lever</th><th scope="col" class="c-status">Status</th><th scope="col" class="c-tix">Tickets so far</th><th scope="col">What desk sees so far</th><th scope="col" class="c-chev"><span class="sr">Open</span></th></tr></thead>'
    + `<tbody>${groups}</tbody></table></div>`;
}

// ---- one lever ----------------------------------------------------------------------------------------
// What keeping a lever off means for a repo's tickets, before " in <repo>".
const OFF = Object.freeze({
  preflight: 'Every worker runs the start-up check',
  wrappers: 'Workers run often-blocked commands directly',
  memory: 'Workers start with full memory',
  'failure-class': 'A ticket whose CI failed for a machine reason is not rerun on its own',
  'review-reuse': 'Every rebase is reviewed again in full',
  codex: 'Claude reviews pull requests',
  effort: 'Every step uses the usual thinking',
  'finder-model': 'Finders stay on their usual model',
  'worker-model': 'Workers stay on their usual model',
  'text-model': 'PRs and ticket comments are written on the usual model',
  meter: 'Workers are not shown what they have used so far',
  'start-text': 'Resumed workers read the whole Stage 3 file',
  'rereview-seats': 'Every review round runs the whole panel',
  'command-chaining': 'Workers are not told to run steps that follow on from each other in one command',
  ledger: 'Queue changes are not logged beside queue.json',
  'ledger-record': 'queue.json is not restored from the ticket log',
  'liveness-lock-aware': 'A worker waiting on its suite or the test lock is still flagged as not progressing',
  'progress-budget': 'Fix tries stop at their fixed counts, whether or not each made progress',
  'triage-model': 'Lanes are picked on the usual model',
  'admission-model': 'The usual model alone checks a ticket before it is admitted',
});
// A pair's panel is on each of its levers' pages, beside any card of the lever's own, so it is named by the pair.
const decideId = (a) => `decide-${idPart(a.pair ?? a.lever)}-${idPart(a.repo)}`;

function choiceHtml(choice, title, does, command) {
  const label = `Copy the ${title.toLowerCase().replace(/\s+/g, '-')} command`;
  return `<div class="choice" data-choice="${esc(choice)}"><div class="stack4"><span class="choice-h">${esc(title)}</span><span class="choice-d">${esc(does)}</span></div>`
    + `<div class="choice-cmd"><code class="mono cmd">${esc(command)}</code><button type="button" class="btn out xs copy" data-copy="${esc(command)}" data-label="${esc(label)}" aria-label="${esc(label)}">Copy</button></div></div>`;
}

// One choice of card `a` on `lever`, in words: its title and what it does.
export function choiceWords(lever, a, choice) {
  if (a.pair) {
    const levers = andList(a.levers ?? []);
    return choice === 'trial' ? { title: 'Test it again', does: `Starts a new trial of ${levers} together in ${a.repo}.` }
      : { title: 'Leave it ended', does: `${cap(levers)} stay on, each alone, in ${a.repo}.` };
  }
  if (choice === 'accept-reset') return { title: 'Count it on today’s code', does: `Keeps testing ${lever} in ${a.repo}, its tickets counted again on the code each ran on from now. It also counts on today’s code every other trial a recount is holding, in every repo, not only this one.` };
  if (choice.startsWith('clear ')) {
    const arm = choice.slice('clear '.length);
    return { title: `Clear ${arm}`, does: `New tickets in ${a.repo} can run on ${arm} again, its checks counted from now. Any other stopped arm stays stopped.` };
  }
  if (choice === 'off') return { title: 'Keep it off', does: `${OFF[lever] ?? `${cap(lever)} stays off`} in ${a.repo}. You can test it again whenever you like.` };
  if (choice === 'trial') {
    const times = a.reverts === 1 ? ' This is the first time desk turned it off.' : a.reverts > 1 ? ` desk has turned it off ${a.reverts} times.` : '';
    return { title: 'Test it again', does: `Starts a new test${a.min ? ` at 0 of ${a.min} tickets` : ''}.${times}${a.freezes_next ? ' If desk turns it off again, it stays off until you turn it back on.' : ''}` };
  }
  // Triage's model is a repo's setting, never a ticket's.
  if (lever === 'triage-model') {
    return choice === a.baseline ? { title: `Keep it on ${choice}`, does: `${OFF[lever]} in ${a.repo}. You can set it again whenever you like.` }
      : { title: `Set it to ${choice}`, does: `Lanes in ${a.repo} are picked on ${choice} again, its comparisons counted afresh.` };
  }
  if (choice === a.baseline) return { title:`Keep it on ${choice}`, does: `Every ticket in ${a.repo} runs on ${choice}, as it does with no test. You can test it again whenever you like.` };
  return { title: `Set it to ${choice}`, does: `Every ticket in ${a.repo} runs on ${choice}.` };
}
// That choice with its command and a Copy button.
function choiceCard(lever, a, { choice, command }) {
  const { title, does } = choiceWords(lever, a, choice);
  return choiceHtml(choice, title, does, command);
}

// Whether `command` is a `levers decide`, which answers every question open on its card at once; any other
// (a recount accepted, an arm cleared) answers only the question that offers it (lever-log.mjs spendsNeedsYou).
export const decides = (command) => String(command).startsWith('levers decide ');

// One question of a card: why desk is asking, dated where the card has several, and its evidence.
function askHtml(q, layer, tz, dated) {
  const why = q.step && q.ticket
    ? `On ${esc(q.ticket)} a worker ran a command that included <span class="key">${esc(q.step.step)}</span>, and the command exited ${esc(q.step.exit)}. desk counts that as the lever’s own step failing, so it turned the lever off. Nothing about ${layer === 'quality-risk' ? 'review quality' : 'what it saves'} was measured.`
    : q.text ? esc(sentence(cap(q.text))) : '';
  const ev = q.evidence ? `<p class="note">Evidence: <span class="mono">${esc(q.evidence.file)}</span>${q.evidence.line != null ? `, line ${esc(q.evidence.line)}` : ''}</p>` : '';
  return `${why ? `<p class="decide-why">${dated ? `<span class="b5">Asked ${esc(when(q.at, tz))}:</span> ` : ''}${why}</p>` : ''}${ev}`;
}

// The panel for a lever's or pair's card: each question open on it, the latest check, each choice with its
// command, and what holds until Ben chooses.
function decisionPanel(lever, layer, a, tz) {
  const head = askHead({ ...a, lever: a.lever ?? lever });
  const asks = a.asks ?? [a];
  const many = asks.length > 1;
  const until = a.turned_off ? `Until you choose, ${esc(lever)} stays ${a.baseline ? `on ${esc(a.baseline)}` : 'off'}. ` : '';
  const every = asks.length === 2 ? 'both questions' : `all ${asks.length} questions`;
  const answers = !many ? '' : a.choices?.every((c) => decides(c.command)) ? ` Any of them answers ${every}.`
    : ` A <span class="mono">levers decide</span> command answers ${every}, and any other answers only its own.`;
  const id = decideId({ ...a, lever: a.lever ?? lever });
  const choices = a.choices?.length ? `<div class="choices">${a.choices.map((c) => choiceCard(lever, a, c)).join('')}</div><p class="note">${until}Run ${a.choices.length === 2 ? 'either command' : 'one of these commands'} in a terminal, and this page updates on the next build.${answers}</p>`
    : `<p class="note">Run <code class="mono">${esc(a.command)}</code> to decide.</p>`;
  return `<section class="decide" id="${id}" aria-labelledby="${id}-h"><h3 id="${id}-h">${esc(head)}</h3>${asks.map((q) => askHtml(q, layer, tz, many)).join('')}${checksHtml(a, tz)}${choices}</section>`;
}

// A check's name as the lever page lists it.
function checkName(name) {
  const n = String(name ?? '').toLowerCase();
  // The codex lever's own checks, ahead of the shared review findings check their names also match.
  if (n === 'codex-p0-p1') return 'Confirmed P0 and P1 findings per Codex run';
  if (n === 'codex-unique-share') return 'Share of findings only Codex raised';
  // The sequential stop rule's own signals (levers-evaluate.mjs), named before the patterns below catch them.
  if (n === 'redo') return 'Stage 7 redos per ticket';
  if (n === 'shadow-misses') return 'Confirmed findings missed, on the shadow sample';
  const band = /^non-convergence-(.+)$/.exec(String(name ?? ''));
  if (band) return `Non-converged tickets, band ${band[1]}`;
  if (/accept/.test(n)) return 'Tickets accepted';
  if (/fix/.test(n)) return 'Fix tries and parks per ticket';
  if (/\bci\b|ci[_-]|red/.test(n)) return 'Failed CI runs per ticket';
  if (/review|p0|p1/.test(n)) return 'Serious review findings per ticket';
  if (/post|merge/.test(n)) return 'Problems after merge';
  if (/park/.test(n)) return 'Hours parked per ticket';
  return cap(n.replace(/[_-]+/g, ' '));
}
const ratioWords = (x) => {
  if (x == null) return DASH;
  const p = Math.round((x - 1) * 100);
  return p === 0 ? 'same' : `${Math.abs(p)}% ${p > 0 ? 'more' : 'fewer'}`;
};
const pointWords = (d) => {
  if (d == null) return DASH;
  const p = Math.round(d * 100);
  return p === 0 ? 'same' : `${Math.abs(p)} ${Math.abs(p) === 1 ? 'point' : 'points'} ${p > 0 ? 'more' : 'fewer'}`;
};
const CHECK = Object.freeze({
  ok: ['s-done', '✓', 'Within the limit'], breached: ['s-fail', '✕', 'Over the limit'], watching: ['s-needs', '◆', 'Close to the limit'],
  too_early: ['s-grey', '·', 'Too early'], no_data: ['s-grey', '·', 'No data yet'], not_applicable: ['s-grey', '·', 'Not applicable'],
});
// A check's sequential test (levers-evaluate.mjs `sprt`): its statistic against its boundary, or a dash
// with none. A band's count rule reads in tickets.
const testWords = (t) => {
  if (!t || t.statistic == null) return DASH;
  if (t.rule === 'count') return `${t.statistic} of ${t.boundary} tickets`;
  return `${t.statistic.toFixed(2)} of ${t.boundary.toFixed(2)}`;
};

function checksTable(gs) {
  if (!gs.length) return '';
  const many = new Set(gs.map((g) => g.repo)).size > 1;
  const rows = gs.map((g) => {
    const [cls, mk, words] = CHECK[g.status] ?? CHECK.no_data;
    // Acceptance is a difference in the share accepted (levers-evaluate.mjs GUARDS, kind 'diff'), so it
    // reads in points; a shadow sample's misses are a share; every other check is a ratio of on to off.
    const f = /accept/i.test(String(g.name ?? '')) ? pointWords : g.name === 'shadow-misses' ? share : ratioWords;
    const limit = g.margin != null ? f(g.margin) : DASH;
    // A shadow sample's share comes with its count: how many confirmed findings the arm missed, of all it found.
    const est = g.name === 'shadow-misses' && g.confirmed > 0 ? `${g.missed} of ${g.confirmed} (${share(g.est)})` : f(g.est);
    return `<tr><td>${esc(checkName(g.name))}${many ? ` <span class="muted">· ${esc(g.repo)}</span>` : ''}</td><td class="n">${esc(est)}</td><td class="n">${esc(limit)}</td><td class="n">${esc(testWords(g.sprt))}</td><td><span class="${cls}"><span class="g">${mk}</span> ${esc(words)}</span></td></tr>`;
  }).join('');
  return `<section aria-labelledby="ck"><div class="sec-h"><h2 id="ck">Checks that keep it honest</h2><span class="sub">desk holds a lever if any of these crosses its boundary</span></div>`
    + `<div class="tbox"><table class="dtable"><thead><tr><th scope="col">Check</th><th scope="col" class="n">With it on, against off</th><th scope="col" class="n">Limit</th><th scope="col" class="n">Test, against its boundary</th><th scope="col">So far</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

// One repo's group of a lever's tickets by value (an arm panel's repo entry).
const pctVs = (x, b) => (x == null || b == null || !b ? DASH : `${x >= b ? '+' : MINUS}${Math.abs(Math.round((x / b - 1) * 100))}%`);
const share = (x) => (x == null ? DASH : `${Math.round(x * 100)}%`);
const latency = (sec) => (sec == null ? DASH : sec >= 3600 ? `${(sec / 3600).toFixed(1)}h` : `${Math.round(sec / 60)}m`);
const tokenCount = (x) => (x == null ? DASH : Math.round(x).toLocaleString('en-US'));
// What a check decided for one arm, in words; `stopped` is an arm stopped for harm.
const DECISION = Object.freeze({ adopt: 'Keep it', revert: 'Turn it off', hold: 'Still testing', stopped: 'Stopped for harm' });

function dataTable(title, intro, cols, groups, id = null) {
  const head = `<tr>${cols.map((c) => `<th scope="col"${c.num ? ' class="n"' : ''}>${esc(c.label)}</th>`).join('')}</tr>`;
  const body = groups.map((g) => `<tr class="grp"><th colspan="${cols.length}" scope="rowgroup">${esc(g.head)}</th></tr>${g.rows.map((r) => `<tr>${r.map((v, i) => (i === 0 ? `<th scope="row">${v}</th>` : `<td${cols[i].num ? ' class="n"' : ''}>${v}</td>`)).join('')}</tr>`).join('')}`).join('');
  return `<section${id ? ` aria-labelledby="${id}"` : ''}><div class="sec-h"><h2${id ? ` id="${id}"` : ''}>${esc(title)}</h2><span class="sub">${esc(intro)}</span></div><div class="tbox"><table class="dtable">${`<thead>${head}</thead>`}<tbody>${body}</tbody></table></div></section>`;
}
// A per-arm report's rows, the baseline first and labelled so: `cells(x, vs)` gives the columns after
// the arm, where `vs(key)` is the arm's change on `key` against the baseline (a dash for the baseline).
function armRows(r, label, cells) {
  const base = r.arms[r.baseline];
  const order = [...(base ? [r.baseline] : []), ...Object.keys(r.arms).filter((a) => a !== r.baseline)];
  return order.map((a) => { const x = r.arms[a]; return [esc(a === r.baseline ? `${a} (baseline)` : label(a)), ...cells(x, (k) => (a === r.baseline ? DASH : pctVs(x[k], base?.[k])), a)]; });
}
const valueRows = (r, label, last) => armRows(r, label, (x, vs, a) => [String(x.tickets), usd(x.usd_per_ticket), vs('usd_per_ticket'), last(a, x)]);

// The tables a lever reports beside its evidence, for this lever only: questions to Ben by arm, handoffs
// by threshold and models against the baseline.
function armTables(lever, view) {
  const mine = (p) => (view.panels[p]?.repos ?? []).filter((r) => r.lever === lever);
  const head = (r, by) => `${r.name} · tickets by ${by}, as of ${String(r.at).slice(0, 10)}`;
  const out = [];
  const asks = mine('asks');
  if (asks.length) {
    const steps = [...new Set(asks.flatMap((r) => Object.values(r.arms).flatMap((a) => Object.keys(a.steps ?? {}))))];
    out.push(dataTable('Questions to you, by arm', 'Per asking ticket: what each step of its questions cost, how often it interrupted you, how many applied by default, and how long an answer took.',
      [{ label: 'Arm' }, { label: 'Tickets', num: true }, ...steps.map((k) => ({ label: `${cap(k)} $ (tokens)`, num: true })), { label: 'Pushes', num: true }, { label: 'Digests', num: true }, { label: 'Defaulted', num: true }, { label: 'Median to answer', num: true }],
      asks.map((r) => ({ head: head(r, 'arm'), rows: Object.entries(r.arms).map(([a, x]) => [esc(a), String(x.tickets), ...steps.map((k) => `${usd(x.steps?.[k]?.usd_per_ticket)} (${tokenCount(x.steps?.[k]?.tokens_per_ticket)})`), esc(String(x.pushes_per_ticket ?? DASH)), esc(String(x.digests_per_ticket ?? DASH)), share(x.defaulted_share), latency(x.median_latency_s)]) })), 'asks-h'));
  }
  const handoffs = mine('handoffs');
  if (handoffs.length) {
    out.push(dataTable('Handoffs, by threshold', 'Per ticket: what it cost and how many times its worker handed off to a fresh session, each threshold against the baseline.',
      [{ label: 'Threshold' }, { label: 'Tickets', num: true }, { label: '$ per ticket', num: true }, { label: 'vs baseline', num: true }, { label: 'Handoffs per ticket', num: true }],
      handoffs.map((r) => ({ head: head(r, 'threshold'), rows: valueRows(r, (a) => `${a}%`, (a, x) => esc(String(x.handoffs_per_ticket ?? DASH))) })), 'handoffs-h'));
  }
  const startText = mine('start_text');
  if (startText.length) {
    out.push(dataTable('Desk text loaded per start, by arm', 'Per start: the bytes of desk text it loaded (its system prompt, first message and agents file, and the desk skill files it read before its first edit), each arm against the baseline.',
      [{ label: 'Arm' }, { label: 'Tickets', num: true }, { label: 'Starts', num: true }, { label: 'Bytes per start', num: true }, { label: 'vs baseline', num: true }],
      startText.map((r) => ({ head: head(r, 'arm'), rows: armRows(r, (a) => a, (x, vs) => [String(x.tickets), String(x.starts), tokenCount(x.bytes_per_start), vs('bytes_per_start')]) })), 'start-text-h'));
  }
  const values = mine('values');
  const verdict = (r, a, x) => (a === r.baseline || !x.decision ? DASH : `<span title="${esc(x.reason ?? '')}">${esc(DECISION[x.decision] ?? x.decision)}</span>`);
  if (values.length && REGISTRY[lever]?.model === 'text') {
    out.push(dataTable('Stage 7 models, each against the baseline', 'Per ticket: what its Stage 7 cost on each model, how often the PR or ticket comment was written again after it, and desk’s decision on that model against the model the repo’s config names.',
      [{ label: 'Model' }, { label: 'Tickets', num: true }, { label: 'Stage 7 $ per ticket', num: true }, { label: 'vs baseline', num: true }, { label: 'Redos per ticket', num: true }, { label: 'Decision' }],
      values.map((r) => ({ head: head(r, 'model'), rows: armRows(r, (a) => a, (x, vs, a) => [String(x.tickets), usd(x.usd_per_ticket), vs('usd_per_ticket'), esc(String(x.redos_per_ticket ?? DASH)), verdict(r, a, x)]) })), 'values-h'));
  } else if (values.length) {
    out.push(dataTable('Models, each against the baseline', 'Per ticket: what it cost on each model, and desk’s decision on that model against the model the repo’s config names.',
      [{ label: 'Model' }, { label: 'Tickets', num: true }, { label: '$ per ticket', num: true }, { label: 'vs baseline', num: true }, { label: 'Decision' }],
      values.map((r) => ({ head: head(r, 'model'), rows: valueRows(r, (a) => a, (a, x) => verdict(r, a, x)) })), 'values-h'));
  }
  const bench = REGISTRY[lever]?.model ? benchTable(lever, view.panels.bench) : '';
  return out.join('') + bench;
}

// Where the old single page's arm and bench tables now are, for its old anchors: the one lever page
// that draws each, or the Levers page where several do or none.
function movedAnchors(view) {
  const levers = (view.panels.board?.levers ?? []).map((l) => l.lever);
  const of = (p) => levers.filter((l) => (view.panels[p]?.repos ?? []).some((r) => r.lever === l));
  const bench = view.panels.bench;
  const holders = { 'asks-h': of('asks'), 'handoffs-h': of('handoffs'), 'values-h': of('values'),
    'bench-h': levers.filter((l) => REGISTRY[l]?.model && (bench?.reports?.length || (bench?.waiting ?? []).some((w) => w.lever === l))) };
  return Object.fromEntries(Object.entries(holders).map(([id, ls]) => [id, ls.length === 1 ? `${leverFile(ls[0])}#${id}` : 'levers.html']));
}

// A model lever's bench results (levers-view.mjs benchPanel): each model the newest bench reports ran,
// its £ per accepted task, pass rate, blind score and, for an endpoint model, whether it passed the gate;
// then this lever's endpoint values no ticket draws now, with why. Nothing until a report or a value waits.
function benchTable(lever, p) {
  const waiting = (p?.waiting ?? []).filter((w) => w.lever === lever);
  if (!p?.reports?.length && !waiting.length) return '';
  const gbp = (a) => (a.gbp_per_task != null ? esc(money(a.gbp_per_task)) : `<span class="muted" title="${esc(a.per_task ?? '')}">${DASH}</span>`);
  const gate = (a) => (!a.gate ? DASH : a.gate.passed ? 'Passed: can be drawn' : `<span title="${esc(a.gate.why)}">Not passed</span>`);
  const rows = (r) => r.arms.map((a) => [esc(a.arm === r.baseline ? `${a.model ?? a.arm} (baseline)` : a.model ?? a.arm), gbp(a),
    a.pass_rate == null ? DASH : `${share(a.pass_rate)} (${a.accepted} of ${a.accepted + a.rejected + (a.failed ?? 0)})`,
    a.score == null ? DASH : `${a.score.toFixed(2)} (${a.score_n} scored)`, gate(a)]);
  const groups = (p.reports ?? []).map((r) => ({ head: `Bench report ${String(r.at).slice(0, 10)} · ${r.report ?? DASH}`, rows: rows(r) }));
  if (waiting.length) groups.push({ head: 'Not drawn on live tickets', rows: waiting.map((w) => [esc(w.value), DASH, DASH, DASH, esc(w.why)]) });
  const baseNotes = (p.reports ?? []).map((r) => `<p class="note">Bench report ${esc(String(r.at).slice(0, 10))} ${r.baseline
    ? `judges endpoint models against ${esc(r.baseline)}${r.baseline_why ? `: ${esc(r.baseline_why)}` : ''}.`
    : `has no baseline arm: ${esc(r.baseline_why ?? 'none recorded')}, so no endpoint model in it can pass.`}</p>`).join('');
  return dataTable('Bench results, by model', 'Each model the bench ran: £ per accepted task, the share of tasks accepted and the blind score. A model on another provider’s endpoint reaches live tickets only once its £ per accepted task is no more than the baseline arm’s and its pass rate no lower.',
    [{ label: 'Model' }, { label: '£ per accepted task', num: true }, { label: 'Pass rate', num: true }, { label: 'Blind score', num: true }, { label: 'Bench gate' }], groups, 'bench-h') + baseNotes;
}

// The lever page's headline: what desk is doing with it and what decides it next.
function leverHeadline(s, r) {
  const c = r.main;
  const keepRule = `keeping ${s.lever} only if tickets with it cost less and nothing got worse`;
  if (r.group === 'testing') return withEligible(r, r.hold ? `Both sides have enough tickets, but the latest check held it: ${holdWhy(r)}` : r.ready ? `Both sides have enough tickets. desk decides at the next check, ${keepRule}.` : `Too early to tell: ${c?.n ?? 0} of ${c?.min ?? s.min ?? DASH} merged tickets on the smaller side so far.`);
  if (r.group === 'kept') return withEligible(r, `desk kept ${s.lever}${c?.repo ? ` in ${c.repo}` : ''}.`);
  if (r.group === 'pinned') return withEligible(r, 'On by hand, so desk shows before and after, not a test.');
  return sentence(seesWords(r));
}

function leverStats(c, text = false) {
  if (!c) return '';
  const st = [];
  const onOff = (lbl, on, off, f, words) => st.push(`<div class="stat"><span class="lb">${lbl}</span><span class="sv">${on == null ? DASH : `${esc(f(on))} <small>on</small>`} · ${off == null ? DASH : `${esc(f(off))} <small>off</small>`}</span><span class="note">${esc(words)}</span></div>`);
  const pctWords = (ratio, less, more) => (ratio == null ? 'too early for a figure' : Math.round((1 - ratio) * 100) === 0 ? 'the same with it on' : `${Math.abs(Math.round((1 - ratio) * 100))}% ${ratio < 1 ? less : more} with it on`);
  if (c.cost) onOff(text ? 'Stage 7 cost per ticket' : 'Cost per ticket', c.cost.usd_per_admitted?.on, c.cost.usd_per_admitted?.off, (x) => `$${x.toFixed(2)}`, pctWords(c.cost.ratio, 'less', 'more'));
  // On the balanced time test the words say how likely the lever is to be too slow (levers-view.mjs timeView).
  const chance = /likely_slower$/.test(c.time?.verdict ?? '') ? ` · ${c.time.label}` : '';
  if (c.time) onOff('Time per ticket', c.time.hours?.on, c.time.hours?.off, (x) => `${x.toFixed(1)}h`, `${pctWords(c.time.ratio, 'faster', 'slower')}${chance}`);
  if (c.effect) st.push(`<div class="stat"><span class="lb">What it changes</span><span class="sv">${esc(cap(c.effect.label ?? DASH))}</span><span class="note">${esc(c.effect.metric ?? '')}${c.effect.est != null && c.effect.unit === 'ratio' ? ` · ${Math.round(Math.abs(c.effect.est) * 100)}% ${c.effect.est < 0 ? 'lower' : 'higher'}` : ''}</span></div>`);
  if (c.cost?.lo90 != null && c.cost?.hi90 != null) {
    const lo = Math.round((1 - c.cost.hi90) * 100);
    const hi = Math.round((1 - c.cost.lo90) * 100);
    const words = lo >= 0 ? `${lo}% to ${hi}% less` : hi <= 0 ? `${-hi}% to ${-lo}% more` : `${-lo}% more to ${hi}% less`;
    st.push(`<div class="stat"><span class="lb">Range desk is 90% sure of</span><span class="sv">${esc(words)}</span><span class="note">${text ? 'Stage 7 ' : ''}cost per ticket, with it on</span></div>`);
  }
  return st.length ? `<div class="stats">${st.join('')}</div>` : '';
}

// A lever's mode in one repo (levers-view.mjs leverMode): what follows the badge's word, and what the mode
// does to that repo's new tickets. A view built before cells carried a mode says so.
const MODES = Object.freeze(['kept', 'by_hand', 'testing', 'off', 'error']);
const modeOf = (c) => c.mode ?? { is: 'error' };
const modeMore = (m, tz) => (m.is === 'off' && (m.status ?? m.at) ? ` · ${m.status ?? dayMonth(m.at, tz)}` : m.value && m.is !== 'off' ? ` · ${m.value}` : '');
function modeEffect(m) {
  if (m.is === 'error') return m.error ? `${basename(m.error.file) || 'Its record'}${m.error.line ? ` line ${m.error.line}` : ''} can’t be read, so desk can’t say which mode it is in.` : 'This build does not record it. The next build will.';
  if (m.is === 'off') return m.why ? sentence(cap(m.why)) : m.at ? 'Not being tested now.' : 'Never tested here.';
  const on = m.is === 'testing' ? 'On for some new tickets and off for the rest, drawn at random.'
    : m.is === 'kept' ? 'On after its test. Some tickets may still run without it, to compare.' : `On for new tickets, because ${m.why}.`;
  return m.only ? `${on} ${sentence(cap(m.only))}` : on;
}
// Whether what the latest evaluation read of a lever (its row `r`, leverRow) is still its mode, so the
// evaluation's words can stand beside it. A view with no modes has nothing to differ from.
const MODE_OF_GROUP = Object.freeze({ testing: 'testing', kept: 'kept', pinned: 'by_hand' });
function standingHolds(r) {
  const cells = r.cells.filter((c) => c.mode && c.mode.is !== 'error');
  const want = MODE_OF_GROUP[r.group];
  if (!cells.every((c) => c.state !== 'eligible' || c.mode.is === 'off')) return false;
  if (!want) return cells.every((c) => c.mode.is === 'off');
  const main = r.main ? cells.filter((c) => c.repo === r.main.repo) : cells.filter((c) => c.state === 'pinned');
  return main.every((c) => c.mode.is === want);
}
// A lever's modes in a sentence: "Kept in desk-skills and being tested in ai-agents."
const lower = (w) => w[0].toLowerCase() + w.slice(1);
const modeSentence = (cells) => sentence(cap(andList(MODES.map((is) => [is, cells.filter((c) => modeOf(c).is === is).map((c) => c.repo)]).filter(([, repos]) => repos.length)
  .map(([is, repos]) => `${lower(BADGE[is][1])} in ${andList(repos)}`))));
// The badges a lever's page is headed with: each mode it is in, naming its repos where they differ.
function modeBadges(cells, needs, tz) {
  const by = new Map();
  for (const is of MODES) for (const c of cells) {
    if (modeOf(c).is !== is) continue;
    const more = modeMore(modeOf(c), tz);
    const k = is + more;
    by.set(k, { is, more, repos: [...(by.get(k)?.repos ?? []), c.repo] });
  }
  // With no repo enrolled the lever is off in every one.
  if (!by.size) by.set('off', { is: 'off', more: '', repos: [] });
  return [...by.values()].map(({ is, more, repos }) => badge(is, `${more}${by.size > 1 ? ` in ${andList(repos)}` : ''}`)).join('') + (needs ? NEEDS_BADGE : '');
}

// The lever's mode in every repo, apart from what was measured, so a lever that is off says so before any figure.
function modeSection(s, tz) {
  const row = (repo, m, more = []) => `<tr data-mode="${esc(repo)}"><th scope="row">${esc(repo)}</th><td>${badge(m.is, modeMore(m, tz))}</td><td>${esc([modeEffect(m), ...more.filter(Boolean).map((x) => sentence(cap(x)))].join(' '))}</td></tr>`;
  const rows = [...(s.cells ?? []).map((c) => row(c.repo, modeOf(c), modeOf(c).is === 'testing' ? [c.held?.why] : [])),
    ...(s.not_enrolled ?? []).map((n) => row(n.repo, { is: 'off', why: 'this repo’s levers row is none or isn’t set, so desk tests nothing here' }))];
  if (!rows.length) return '';
  return '<section aria-labelledby="md"><div class="sec-h"><h2 id="md">Mode</h2><span class="sub">opening this page changes nothing</span></div>'
    + `<div class="tbox"><table class="dtable"><thead><tr><th scope="col">Repo</th><th scope="col">Mode now</th><th scope="col">Effect</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></section>`;
}

// The line on a lever whose registry entry sets no minimum saving, which the rule never adopts.
const noMinimum = (lever) => (REGISTRY[lever] && REGISTRY[lever].mechanism.minimum == null ? '<p class="note">No minimum saving is set for this lever, so it can’t be adopted until one is.</p>' : '');

function leverBody(s, view) {
  const tz = s.tz;
  const waiting = s.waiting ?? [];
  const r = leverRow({ lever: s.lever, layer: s.layer, min: s.min, cells: (s.cells ?? []).map((c) => ({ ...c, ...(c.sample ?? {}) })) }, waiting);
  const holds = standingHolds(r);
  const intro = `<section class="verdict" aria-labelledby="vh">${WHAT[s.lever] ? `<p class="lead">${esc(WHAT[s.lever])}</p>` : ''}<h2 id="vh">${esc(holds ? leverHeadline(s, r) : modeSentence(r.cells))}</h2>${noMinimum(s.lever)}</section>`;
  const stats = leverStats(r.main, REGISTRY[s.lever]?.model === 'text');
  const measured = `<section aria-labelledby="mr"><div class="sec-h"><h2 id="mr">Measured results</h2>${stats && r.main?.repo ? `<span class="sub">in ${esc(r.main.repo)}</span>` : ''}</div>${stats ? `<div class="verdict">${stats}</div>` : '<p class="note">Nothing measured yet.</p>'}</section>`;
  const decide = waiting.map((a) => decisionPanel(s.lever, s.layer, a, tz)).join('');
  const sampledCells = (s.cells ?? []).filter((c) => c.sample);
  const started = (repo) => (s.changes ?? []).filter((e) => e.repo === repo && e.kind === 'transition' && e.to === 'trial').map((e) => e.at).sort()[0];
  const tickets = sampledCells.length
    ? `<section aria-labelledby="tk"><div class="sec-h"><h2 id="tk">Tickets so far</h2><span class="sub">each ticket is on or off at random when it’s admitted</span></div><div class="tbox"><table class="dtable"><thead><tr><th scope="col">Repo</th><th scope="col" class="n">With it on</th><th scope="col" class="n">With it off</th><th scope="col" class="n">Needed each side</th><th scope="col">Since</th></tr></thead><tbody>`
      + sampledCells.map((c) => `<tr><th scope="row">${esc(c.repo)}${c.state === 'eligible' ? ` <span class="note">${esc(c.status)}</span>` : ''}</th><td class="n">${c.sample.on ?? DASH}</td><td class="n">${c.sample.off ?? DASH}</td><td class="n">${c.sample.min ?? DASH}</td><td>${started(c.repo) ? esc(dayMonth(started(c.repo), tz)) : DASH}</td></tr>`).join('')
      + `${(s.not_enrolled ?? []).length ? `<tr><td colspan="5" class="muted">${esc(andList(s.not_enrolled.map((n) => n.repo)))} ${s.not_enrolled.length === 1 ? 'isn’t' : 'aren’t'} enrolled.</td></tr>` : ''}</tbody></table></div></section>`
    : `<section aria-labelledby="tk"><div class="sec-h"><h2 id="tk">Tickets so far</h2></div><p class="note">${esc(holds ? seesWords(r) : 'No merged ticket counted yet.')}</p></section>`;
  const history = (s.changes ?? []).length
    ? `<section aria-labelledby="hi"><div class="sec-h"><h2 id="hi">History</h2><a class="lnk end" href="changes.html">Every change</a></div><div class="card list">${[...s.changes].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, HISTORY_ROWS).map((e) => `<div class="hrow"><span class="w">${esc(when(e.at, tz))}</span><span class="t">${esc(clip(changeWhat(e)))}${e.wording ?? e.reason ? `<span class="note"> · ${esc(clip(cap(e.wording ?? e.reason)))}</span>` : ''}</span></div>`).join('')}${s.changes.length > HISTORY_ROWS ? `<div class="hrow"><span class="t note">and ${plural(s.changes.length - HISTORY_ROWS, 'earlier change')}, on Changes</span></div>` : ''}</div></section>`
    : '';
  return `${notes(s.board)}${intro}${modeSection(s, tz)}${decide}${measured}${tickets}${checksTable(s.guardrails ?? [])}${armTables(s.lever, view)}${history}`;
}

// ---- trends -----------------------------------------------------------------------------------------------
function trendCard(key, metric, repo, marksOut) {
  const m = MET[key];
  const s = standing(key, metric);
  const c = metric.callouts ?? {};
  const left = leftOutWords(key, metric);
  const views = RANGES.map(([k]) => {
    const ch = chartSvg(key, metric, k, { w: 460, h: 230, repo });
    if (key === 'cost') marksOut[k] = ch.marks;
    return rangeView(k, ch.svg);
  }).join('');
  const cell = (lbl, v, grey) => `<div class="cell"><span class="lb">${lbl}</span><span class="cv${grey ? ' muted' : s.over ? ' s-fail' : ''}">${esc(figure(key, v))}</span></div>`;
  return `<section class="card tcard${s.over ? ' bad' : ''}" aria-labelledby="t-${key}"><div class="ch"><h3 id="t-${key}">${esc(m.title)}</h3>${repo ? `<span class="sub">${esc(repo)}</span>` : ''}${statusHtml(s)}${m.sub ? `<span class="sub end">${esc(m.sub)}</span>` : ''}</div>${views}`
    + `${left ? `<p class="note">Leaves out ${esc(left)}.</p>` : ''}<div class="cells">${cell('Yesterday', c.yesterday)}${cell('Last week', c.last_week)}${cell('This month', c.mtd)}${cell('Before levers', metric.baseline?.value, true)}</div></section>`;
}

// What the charts count: the merges, each once, and the admissions behind them; the red bases' repairs, whose
// spend no chart holds; and each merge desk could not count, with why.
const GAPS_SHOWN = 50;
function countsCard(c, repo, tz) {
  const by = `<span class="sub">${esc(repo ?? 'All repos')}</span>`;
  const head = `<section class="card tcard reading" aria-labelledby="t-counts"><div class="ch"><h3 id="t-counts">What these charts count</h3>${by}</div>`;
  const r = c.repairs;
  const repairs = r ? `Red-base repairs: ${usd(r.usd)} on ${plural(r.tickets, 'repair')}, merged or not${r.unknown ? `, ${r.unknown} of them with a cost desk couldn’t read in full` : ''}. They are in no chart.`
    : 'Red-base repairs: none ran.';
  const gapWords = (g) => `${g.key}${repo ? '' : ` (${g.repo})`}${g.pr == null ? '' : `, PR #${g.pr}`}${g.merged_at ? `, merged ${dayMonth(g.merged_at, tz)}` : ''}: ${g.why}`;
  const gaps = c.gaps ?? [];
  const list = gaps.slice(0, GAPS_SHOWN); // cut-ok: a list
  const more = gaps.length > list.length ? `<li>and ${plural(gaps.length - list.length, 'more merge')}</li>` : '';
  return `${head}<p>${plural(c.shipments, 'merged PR')} from ${plural(c.admissions, 'admission')}, over the last ${c.days} days. A PR counts once, however often its ticket was admitted.</p><p>${esc(repairs)}</p>`
    + `<p>${gaps.length ? `Not counted: ${plural(gaps.length, 'merge')} desk’s records can’t place.` : 'Every merge on record is counted.'}</p>${gaps.length ? `<ul class="gaps">${list.map((g) => `<li>${esc(gapWords(g))}</li>`).join('')}${more}</ul>` : ''}</section>`;
}

function trendsBody(s) {
  const tz = s.tz;
  const ms = s.metrics ?? {};
  const first = s.first_recorded;
  const repo = s.repo ?? null;
  const marks = {};
  const cards = TREND_ORDER.filter((k) => ms[k]).map((k) => trendCard(k, { ...ms[k], markers: s.markers }, repo, marks)).join('');
  const explain = `<section class="card tcard reading" aria-labelledby="t-read"><h3 id="t-read">Reading 6 weeks · 12 months</h3><p>Each chart is two charts side by side. On the left, one point for each of the last 6 weeks, Monday to Sunday. On the right, one point for each of the last 12 months. A hollow point is a month that hasn’t finished.</p><p>Only lever changes are marked there, one marker per week or month. A marker like 2 +1 means change 2 and one more in that week. Claude Code updates, PRs and settings are marked in Last 30 days and listed on Changes.</p><p>${first ? `Weeks and months before ${esc(dayLabel(first))} are hatched: desk has no tickets from then` : 'Weeks and months before desk started recording are hatched: desk has no tickets from then'}, so they are left empty, never drawn as 0.</p></section>`;
  const head = `<div class="thead">${rangeControl(true)}${repoControl(s.repos ?? [], repo)}<span class="note">One choice drives every chart.${repo ? ` Every figure covers ${esc(repo)} alone.` : ''}${first ? ` desk started recording on ${esc(dayLabel(first))}, so earlier weeks and months are empty.` : ' desk hasn’t recorded a ticket yet, so every chart is empty.'}</span></div>`
    + '<div class="legend lrow"><span><i class="sw"></i>Now</span><span><i class="sw before"></i>Before levers</span><span><span class="mk lev">1</span>A lever changed</span><span><span class="mk">1</span>Another change</span><span><span class="mk lev">2 +1</span>Several in one week or month</span><span><i class="sw sofar"></i>So far</span><span><i class="sw nodata"></i>No data</span></div>';
  const list = RANGES.map(([k]) => rangeView(k, marks[k]?.length ? `<section class="card mlist">${markList(marks[k], k, tz)}</section>` : '')).join('');
  return `${notes(s)}${head}<div class="tgrid">${cards}${explain}</div>${list}${s.coverage ? countsCard(s.coverage, repo, tz) : ''}${s.cost_split ? splitCards(s, repo) : ''}${s.idle_work ? idleCard(s.idle_work, repo) : ''}${s.hold_hours ? holdCards(s.hold_hours, repo) : ''}${s.quota ? quotaCards(s.quota, repo) : ''}`;
}

// ---- hold hours, your minutes and other subscriptions' allowance (hold-hours.mjs), on this computer only ----
const NO_DATA = 'No data';
const mins = (m) => `${m < 10 ? m.toFixed(1) : Math.round(m)} min`;
const pts = (p) => `${p < 10 ? p.toFixed(1) : Math.round(p)} points`;
const noData = (why) => `<span class="muted">${NO_DATA}</span><span class="note"> · ${esc(why)}</span>`;
const cardTable = (id, title, sub, cols, rows, foot = '') => `<section class="card tcard" aria-labelledby="${id}"><div class="ch"><h3 id="${id}">${esc(title)}</h3><span class="sub end">${esc(sub)}</span></div>`
  + `<div class="tbox"><table class="dtable"><thead><tr>${cols.map((c, i) => `<th scope="col"${i ? ' class="n"' : ''}>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><th scope="row">${r[0]}</th>${r.length === 2 ? `<td colspan="${cols.length - 1}">${r[1]}</td>` : r.slice(1).map((v) => `<td class="n">${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${foot}</section>`;
// What a section's line says it covers: `repo` alone where one is picked, else `every`.
const covers = (repo, every) => (repo ? `${repo} alone` : every);
// The cost per ticket by token kind (levers-view.mjs splitOf), and the sessions behind it in the worker logs
// against the usage ledger's (usage-ledger.mjs matchSessions).
const KIND_WORDS = Object.freeze({ input: 'Fresh input', cache_read: 'Cache reads', cache_write_5m: 'Cache writes kept 5 minutes', cache_write_1h: 'Cache writes kept 1 hour', output: 'Output' });
const signed = (x) => (x ? `${x > 0 ? '+' : MINUS}${usd(Math.abs(x))}` : usd(0));
function splitCards(s, repo = null) {
  const periods = [['last_week', 'Last week'], ['mtd', 'This month'], ['to_date', `Last ${s.coverage.days} days`]].map(([k, label]) => ({ label, ...s.cost_split[k] }));
  const count = (n) => (n >= 1e6 ? MET.tokens.v(n / 1e6) : tokenCount(n));
  const row = (label, of) => [label, ...periods.map((p) => (p.cost == null ? DASH : of(p)))];
  const unknown = (n) => (n ? `Unknown<br><span class="note">${count(n)} tokens</span>` : 'None');
  const models = [...new Set(periods.flatMap((p) => p.no_price?.models ?? []))].sort();
  const covered = ({ tickets: n }) => (n.merged ? `${n.covered} of ${n.merged} (${share(n.covered / n.merged)})` : DASH);
  const rows = [
    ...Object.entries(KIND_WORDS).map(([k, label]) => row(esc(label), (p) => `${usd(p.parts[k].usd)}<br><span class="note">${count(p.parts[k].tokens)} tokens</span>`)),
    row('Permission checks before each start', (p) => usd(p.preflight_usd)),
    row('Cache writes with no lifetime recorded', (p) => unknown(p.no_lifetime)),
    row(`Tokens with no known price${models.length ? `<br><span class="note">${esc(andList(models))}</span>` : ''}`, (p) => unknown(p.no_price.tokens)),
    row('Not explained by the lines above', (p) => signed(p.gap)),
    row('<span class="b5">Cost per ticket</span>', (p) => `<span class="b5">${usd(p.cost)}</span>`),
    ['Tickets covered', ...periods.map(covered)],
  ];
  const empty = periods.filter((p) => p.cost == null).map((p) => ` ${esc(p.label)}: ${esc(p.reason)}.`).join('');
  const split = cardTable('t-split', 'Cost per ticket by token kind', 'Each run at its own model’s list prices', ['Per ticket', ...periods.map((p) => p.label)], rows,
    `<p class="note">Desk never guesses a price, so what the unknown tokens cost is in the line not explained. That line is above zero where tickets cost more than the lines above it, and below zero where they cost less. A ticket is covered when its cost and every run’s tokens were read.${empty}</p>`);
  const m = s.sessions;
  const unread = m ? m.both.unread + m.log_only.unread + m.ledger_only.unread : 0;
  const foot = !m ? '' : [
    m.both.differ ? `${plural(m.both.differ, 'session')} in both ${m.both.differ === 1 ? 'differs' : 'differ'}, by ${usd(m.both.apart_usd)} added up.` : m.both.sessions ? 'No session in both differs by a cent or more.' : '',
    unread ? `${plural(unread, 'session')} with no dollars recorded ${unread === 1 ? 'is' : 'are'} counted but not in the dollars.` : '',
    m.ledger_only.cloud ? `${m.ledger_only.cloud} of those only in the usage ledger ran in the cloud, which leaves no worker log.` : '',
    'Dollars leave out the permission checks before each start.'].filter(Boolean).join(' ');
  const matched = !m ? '' : cardTable('t-sessions', 'Data quality: worker logs against the usage ledger', 'Sessions of the tickets these charts count', ['Session is in', 'Sessions', 'Worker logs', 'Usage ledger', 'Difference'], [
    ['Both', String(m.both.sessions), usd(m.both.log_usd), usd(m.both.ledger_usd), signed(m.both.difference)],
    ['Worker logs only, unmatched', String(m.log_only.sessions), usd(m.log_only.usd), DASH, DASH],
    ['Usage ledger only, unmatched', String(m.ledger_only.sessions), DASH, usd(m.ledger_only.usd), DASH],
  ], `<p class="note">${esc(foot)}</p>`);
  return `<section aria-labelledby="wm"><div class="sec-h"><h2 id="wm">Where the money goes</h2><span class="sub">${esc(covers(repo, 'All repos'))}. On this computer only, never in a shared page</span></div><div class="tgrid">${s.admitted_weeks ? weeksCard(s.admitted_weeks) : ''}${split}${matched}</div></section>`;
}
// What each week's admissions cost, merged or not (admission-weeks.mjs), beside the red-base repairs and the
// runs tied to no ticket. A total that leaves something out is marked ≥.
function weeksCard(weeks) {
  const none = `<span class="muted">${NO_DATA}</span>`;
  const row = (label, of) => [label, ...weeks.map((w) => (w.reason ? none : of(w)))];
  const total = (x, short) => `${short ? '≥ ' : ''}${usd(x)}`;
  const spent = (x, one) => (x.n ? `${total(x.usd, x.incomplete)}<br><span class="note">${plural(x.n, one)}</span>` : 'None');
  const bold = (x) => `<span class="b5">${x}</span>`;
  const loose = ({ untied: x }) => {
    if (x.n == null || (!x.n && x.partial)) return none;
    if (!x.n) return 'None';
    return `${x.unknown === x.n ? 'Unknown' : total(x.usd, x.unknown || x.partial)}<br><span class="note">${plural(x.n, 'run')}${x.unknown ? `<br>${x.unknown} not priced` : ''}</span>`;
  };
  const rows = [
    row('Merged', (w) => spent(w.merged, 'ticket')), row('Still open', (w) => spent(w.open, 'ticket')), row('Failed', (w) => spent(w.failed, 'ticket')),
    ...(weeks.some((w) => w.finished?.n) ? [row('Finished, no merge on record', (w) => spent(w.finished, 'ticket'))] : []),
    row(bold('Every admission'), (w) => bold(spent(w.all, 'admission'))),
    row(bold('Spend per admission'), (w) => bold(w.per_admission == null ? DASH : total(w.per_admission, w.all.incomplete))),
    row('Cost not known in full<br><span class="note">≥ marks a total that is a minimum</span>', (w) => (w.all.incomplete ? `${w.all.incomplete} of ${w.all.n}` : 'None')),
    row('Red-base repairs', (w) => spent(w.repairs, 'repair')),
    ['Runs tied to no ticket', ...weeks.map(loose)],
  ];
  return cardTable('t-admitted', 'Spend on every admission, merged or not', 'By the week each ticket was admitted, over its first 7 days', ['Week from', ...weeks.map((w) => `${dayLabel(w.week)}${w.maturing ? ', maturing' : ''}`)], rows,
    '<p class="note">Each ticket counts what it spent in the 7 days after its own admission, and where it stood at the end of them. A week is maturing until every ticket in it has had its 7 days. A ticket whose PR is still open counts as open. So does one that failed and was sent round again later, where desk’s ticket ledger has no record of the failure. A cost isn’t known in full when a run recorded none, ran in the cloud or was still going at the end. Red-base repairs and runs tied to no ticket are in no other line. Calls about one ticket made outside its worker, such as its triage, are not counted here.</p>');
}
// Each repo's weekly hours with no worker running while a ticket was stuck (idle-hours.mjs), the hours
// counted under each figure.
function idleCard(d, repo = null) {
  const weeks = d.repos[0]?.weeks ?? [];
  const cell = (w) => (w.idle_hours == null ? `<span class="muted">${NO_DATA}</span>` : `${hrs(w.idle_hours)}<br><span class="note">of ${hrs(w.counted_hours)}</span>`);
  const rows = d.repos.length ? d.repos.map((r) => [esc(r.name), ...r.weeks.map(cell)]) : [['Repos', noData('no repo is set up for desk')]];
  const foot = '<p class="note">Counted in half hours from the passes on this computer. The smaller figure is the hours counted: a half hour with no pass, or whose cloud sessions were not recorded, is left out. No data: no half hour of that week could be counted, or no stuck ticket had been recorded by then.</p>';
  const table = cardTable('t-idle', 'Hours with no worker running while a ticket was stuck', 'Weeks start on Monday', ['Repo', ...weeks.map((w) => `${dayLabel(w.week)}${w.so_far ? ', so far' : ''}`)], rows, foot);
  return `<section aria-labelledby="iw"><div class="sec-h"><h2 id="iw">Idle with work queued</h2><span class="sub">${esc(covers(repo, 'Each repo'))}, week by week</span></div>${table}</section>`;
}
const TOP_HELD = 10;
function holdCards(h, repo = null) {
  if (h.state === 'error') return notes(h);
  const window = `Tickets shipped in the last ${h.window_days} days: ${h.shipped ?? 0}`;
  const causeRows = [...(h.causes ?? []), ...(h.unsplit ? [h.unsplit] : [])].map((c) => (c.hours == null ? [esc(c.label), noData(c.reason)]
    : [esc(c.label), hrs(c.hours), String(c.tickets), hrs(c.per_ticket)]));
  const held = (h.tickets ?? []).slice(0, TOP_HELD); // cut-ok: a list
  const labelOf = Object.fromEntries([...(h.causes ?? []), ...(h.unsplit ? [h.unsplit] : [])].map((c) => [c.cause, c.label]));
  const top = held.length ? `<p class="note">Held longest: ${held.map((x) => esc(`${x.key} (${x.repo}) ${hrs(x.total)}, ${Object.entries(x.hours).map(([c, v]) => `${labelOf[c] ?? c} ${hrs(v)}`).join(', ')}`)).join(' · ')}${h.tickets.length > TOP_HELD ? ` · and ${plural(h.tickets.length - TOP_HELD, 'more ticket')}` : ''}</p>` : '';
  const holds = cardTable('t-hold', 'Hold hours by cause', window, ['Cause', 'Hours', 'Tickets', 'Per shipped ticket'], causeRows, top);
  const p = h.person ?? {};
  const personRow = (label, f) => (f?.per_item == null ? [esc(label), noData(f?.reason ?? NO_DATA)] : [esc(label), mins(f.per_item), String(f.n), String(f.tickets)]);
  const person = cardTable('t-person', 'Your minutes', 'From when it reached you to your answer', ['Per', 'Minutes each', 'Answered', 'Tickets'],
    [personRow('Park', p.parks), personRow('Escape', p.escapes)]);
  const a = h.allowance ?? {};
  const allowRow = (f) => (f.per_ticket == null ? [esc(f.label), noData(f.reason ?? NO_DATA)] : [esc(f.label), pts(f.per_ticket), String(f.measured), String(f.unknown)]);
  const allowance = cardTable('t-allow', 'Allowance per shipped ticket', 'Rise in each subscription’s own 7-day reading', ['Subscription', 'Per ticket', 'Measured', 'No earlier reading'],
    Object.values(a).map(allowRow));
  return `<section aria-labelledby="hh"><div class="sec-h"><h2 id="hh">Held and your time</h2><span class="sub">${esc(covers(repo, 'All repos'))}. On this computer only, never in a shared page</span></div><div class="tgrid">${holds}${person}${allowance}</div></section>`;
}

// ---- use of the usage limits per shipped ticket, at calibrated weights (quota-per-ticket.mjs), on this computer only ----
const MODE_LABELS = { headless: 'Headless', interactive: 'Interactive' };
const WIN_LABELS = { five_hour: '5-hour', seven_day: 'Weekly' };
const QUOTA_WEEKS = 12;
const QUOTA_TICKETS = 15;
const QUOTA_DAYS = 7;
const p1 = (v) => (v == null ? '' : v < 10 ? v.toFixed(1) : String(Math.round(v)));
const range = (f) => `${p1(f.points)} <span class="note">(${p1(f.lo)} to ${p1(f.hi)})</span>`;
// With `repo`, that repo's tickets alone: the calibration and the use this computer doesn't explain are the
// whole machine's, so they are drawn only for every repo.
function quotaCards(q, repo = null) {
  if (q.state === 'error') return notes(q);
  const label = (a) => esc(q.labels?.[a] ?? a);
  const trend = q.trend ?? { mix: {}, weeks: [] };
  const mix = Object.entries(trend.mix).map(([b, s]) => `${b} ${Math.round(s * 100)}%`).join(', ');
  const weeks = trend.weeks.slice(-QUOTA_WEEKS);
  const trendRows = weeks.length ? weeks.map((w) => [esc(dayLabel(w.week)), String(w.n), p1(w.raw), `${p1(w.standardised)}${w.missing.length ? ` <span class="note">(no ${esc(w.missing.join(', '))})</span>` : ''}`])
    : [['All weeks', noData(q.note ?? (q.tickets?.length ? 'no shipped ticket has a weekly figure yet' : 'no ticket has shipped since the usage ledger started'))]];
  const trendCard = cardTable('t-qtrend', 'Weekly limit per shipped ticket', mix ? `Standardised to the whole record’s mix of sizes: ${mix}` : 'Raw and standardised to the mix of sizes',
    ['Week', 'Tickets', 'Raw', 'Standardised'], trendRows, '<p class="note">Points of the weekly limit each ticket used, on average. The standardised series weighs each size by its share of every ticket recorded, so a week of larger tickets does not read as dearer.</p>');
  const tickets = [...(q.tickets ?? [])].sort((a, b) => String(b.merged_at).localeCompare(String(a.merged_at))).slice(0, QUOTA_TICKETS); // cut-ok: a list
  const reason = (t, w) => Object.values(t.accounts).map((a) => a[w]?.reason).find(Boolean) ?? 'no session of it is on the usage ledger';
  // A ticket on more than one account adds points of different limits: each account's are named beside the sum.
  const perAccount = (t, w) => (Object.keys(t.accounts).length > 1 ? ` <span class="note">(${Object.entries(t.accounts).map(([a, x]) => `${label(a)} ${p1(x[w].points)}`).join(', ')})</span>` : '');
  const used = (t, w) => (t.total[w] ? `${range(t.total[w])}${perAccount(t, w)}` : noData(reason(t, w)));
  const sessionNotes = (t) => [t.escalated && `${t.escalated} escalated`, t.unknown && `${t.unknown} not read, left out`, t.missing.length && `no weight for ${t.missing.join(', ')}, left out`].filter(Boolean);
  const ticketRows = tickets.map((t) => (t.state === 'incomplete' ? [esc(`${t.key} (${t.repo})`), noData('incomplete: its cloud session’s use was not captured')]
    : [esc(`${t.key} (${t.repo})`), esc(t.band), used(t, 'seven_day'), used(t, 'five_hour'),
      `${t.sessions}${sessionNotes(t).length ? ` <span class="note">(${esc(sessionNotes(t).join('; '))})</span>` : ''}`]));
  const ticketCard = cardTable('t-qticket', 'Limits used per shipped ticket', 'Every session counted: escalations, failed tries and cloud sessions too',
    ['Ticket', 'Size', 'Weekly points (90%)', '5-hour points (90%)', 'Sessions'], ticketRows.length ? ticketRows : [['Tickets', noData('no ticket has shipped since the usage ledger started')]]);
  const head = q.note ? `<p class="note">${esc(q.note)}</p>` : '';
  const section = (cards) => `<section aria-labelledby="qt"><div class="sec-h"><h2 id="qt">Usage limits per ticket</h2><span class="sub">${esc(covers(repo, 'All repos'))}. On this computer only, never in a shared page</span></div>${head}<div class="tgrid">${cards}</div></section>`;
  if (repo) return section(`${trendCard}${ticketCard}`);
  const calRows = Object.entries(q.calibration ?? {}).flatMap(([a, c]) => ['headless', 'interactive'].flatMap((m) => ['seven_day', 'five_hour'].map((w) => {
    const f = c[m]?.[w] ?? {};
    const name = `${label(a)}, ${MODE_LABELS[m]}, ${WIN_LABELS[w]}`;
    if (f.k == null) return [name, noData(`${f.reason ?? NO_DATA}${f.spans ? ` (${plural(f.spans, 'span')}, ${plural(f.readings, 'reading')})` : ''}`)];
    return [name, String(f.spans), String(f.readings), `${f.k} <span class="note">(${f.lo} to ${f.hi})</span>`, f.lower_bound ? 'Yes' : 'No'];
  })));
  const calCard = cardTable('t-qcal', 'Calibration', `Each account’s use, headless and interactive apart, over the last ${q.window_days} days`,
    ['Account, use, window', 'Spans', 'Readings', 'Points per unit (90%)', 'Lower bound'], calRows.length ? calRows : [['Accounts', noData('no session on the usage ledger holds a reading of the limits')]],
    '<p class="note">A span is two readings of one limit with only one kind of use between them. A unit is a million tokens at the bench’s weights for each model and token type. Lower bound: a span ended at a full limit, so it rose less than its use.</p>');
  const days = (q.days ?? []).filter((d) => d.day >= addDays(q.to.slice(0, 10), -(QUOTA_DAYS - 1))); // cut-ok: a date
  const dayRows = days.map((d) => (d.unexplained ? [esc(`${dayLabel(d.day)}, ${q.labels?.[d.account] ?? d.account}`), p1(d.movement), range(d.explained), range(d.unexplained), d.share == null ? '' : `${Math.round(d.share * 100)}%`]
    : [esc(`${dayLabel(d.day)}, ${q.labels?.[d.account] ?? d.account}`), noData(d.reason)]));
  const weekRows = (q.weeks ?? []).slice(-4).map((w) => [esc(`Week of ${dayLabel(w.week)}, ${q.labels?.[w.account] ?? w.account}`),
    w.cloud ? `Outside ${range(w.unexplained)}, captured cloud ${range(w.cloud)}: ${w.match ? 'they match' : 'they do not match'}` : noData(w.reason)]);
  const outsideCard = cardTable('t-qout', 'Not explained by this computer', 'The rise in each account’s weekly reading that local use does not explain: the outside or cloud share',
    ['Day, account', 'Rise', 'Local use', 'Outside or cloud', 'Share'], dayRows.length ? [...dayRows, ...weekRows] : [['Days', noData(`no two readings of a weekly limit in the last ${QUOTA_DAYS} days`)]]);
  return section(`${trendCard}${ticketCard}${calCard}${outsideCard}`);
}

// ---- changes --------------------------------------------------------------------------------------------------
function sideBox(e, side, page, nowMs) {
  const x = e[side];
  if (!x) return '';
  const days = page.window_days ?? 7;
  const what = e.kind === 'pr' ? 'this PR' : 'it';
  const open = side === 'after' && x.final_on;
  const done = Math.max(0, Math.min(days, Math.floor((nowMs - Date.parse(e.at)) / DAY_MS)));
  const lbl = side === 'before' ? `Before · ${days} days up to ${what}` : open ? `After · ${done} of ${days} days so far` : `After · ${days} days`;
  // The median is over the merged tickets with a cost recorded (desk-changes.mjs), so that is its count.
  const value = x.median_usd != null ? `<span class="bv">${esc(usd(x.median_usd))}</span> a ticket · ${plural(x.costed ?? x.accepted ?? 0, 'ticket')}` : `${DASH} ${esc(x.why?.median_usd ?? 'not recorded')}`;
  const b = e.before?.median_usd;
  const vs = side === 'after' && x.median_usd != null && b ? `<span class="note">${Math.abs(Math.round((x.median_usd / b - 1) * 100))}% ${x.median_usd <= b ? 'less' : 'more'}${open ? ' so far' : ''}</span>` : '';
  // p0 is serious findings per audited PR (desk-changes.mjs), a rate, not a count.
  const audit = x.p0 != null ? `<span class="note">${x.p0 ? `${Number(x.p0.toFixed(2))} serious review findings a PR` : 'No serious review findings'} in ${plural(x.audited ?? 0, 'checked PR')}</span>` : '';
  const fin = open ? `<span class="note">Fills in as tickets finish; final on ${esc(dayMonth(x.final_on, page.tz))}.</span>` : '';
  return `<div class="bx${open ? ' open' : ''}"><span class="note">${esc(lbl)}</span><span>${value}</span>${vs}${audit}${fin}</div>`;
}

// A settings change shows at most SETTINGS_ROWS rows, and each side of a row at most SETTINGS_CHARS of
// its values, then how many more: one save that rewrites long lists in every row would otherwise make a
// single change bigger than a page may be (AC1). desk-changes.mjs prints them in full.
const SETTINGS_ROWS = 30;
const SETTINGS_CHARS = 300;
// A change's title or note as a page shows it: at most SETTINGS_CHARS characters, since a commit with
// no PR is titled by its whole subject.
const clip = (s, n = SETTINGS_CHARS) => { const t = String(s ?? ''); return t.length > n ? `${cutText(t, n)}…` : t; };
// A lever page's History shows its newest HISTORY_ROWS changes; the rest are on Changes.
const HISTORY_ROWS = 50;
// The most one change takes on a page: one bigger shows only its summary line, every part of it clipped.
const ENTRY_BYTES = 120 * 1024;
function settingsValues(xs) {
  const all = (xs ?? []).map(String);
  if (!all.length) return 'none';
  const shown = [];
  let n = 0;
  for (const x of all) {
    if (shown.length && n + 2 + x.length > SETTINGS_CHARS) break;
    shown.push(x.length > SETTINGS_CHARS ? `${cutText(x, SETTINGS_CHARS)}…` : x);
    n += x.length + 2;
  }
  const more = all.length - shown.length;
  return `${esc(shown.join(', '))}${more ? ` <span class="muted">and ${more} more</span>` : ''}`;
}
function settingsRows(rows = []) {
  const li = rows.slice(0, SETTINGS_ROWS).map((r) => `<li>${r.repo ? `<span class="muted">${esc(clip(r.repo))} · </span>` : ''}${esc(clip(r.row))}: ${settingsValues(r.was)} to ${settingsValues(r.now)}${r.edits > 1 ? ` <span class="muted">(${r.edits} edits)</span>` : ''}${r.redacted?.includes('secret') ? ' <span class="muted">(values not shown)</span>' : ''}</li>`).join('');
  const more = rows.length - SETTINGS_ROWS;
  return `<ul class="srows">${li}${more > 0 ? `<li class="muted">and ${plural(more, 'more row')}</li>` : ''}</ul>`;
}

function entryHtml(e, page, nowMs) {
  const tz = page.tz;
  const right = e.kind === 'pr' ? `${e.ticket ? `<span class="note">${esc(clip(e.ticket))}</span>` : ''}${e.pr != null ? `<span class="mono b5">#${esc(clip(e.pr))}</span>` : e.sha ? `<span class="mono note">${esc(clip(e.sha))}</span>` : ''}`
    : e.kind === 'settings' ? '<span class="note">no before-and-after</span>' : e.ticket ? `<span class="note">${esc(clip(e.ticket))}</span>` : '';
  const ba = e.before || e.after;
  let detail = '';
  if (e.kind === 'settings') {
    detail = settingsRows(e.rows);
  } else if (e.kind === 'lever') {
    detail = `${e.note ? `<p class="note">${esc(clip(cap(e.note)))}</p>` : ''}${(e.levers ?? []).length ? `<p>${e.levers.map((l) => `<a class="lnk" href="${leverFile(l)}">See ${esc(l)}</a>`).join(' · ')}</p>` : ''}`;
  } else if (ba) {
    detail = `<div class="bxs">${sideBox(e, 'before', page, nowMs)}${sideBox(e, 'after', page, nowMs)}</div>`;
  } else {
    detail = `<p class="note">${esc(cap(e.why?.figures ?? 'No before-and-after recorded'))}.</p>`;
  }
  // A change `levers undo` reverses names its repo and lever, for the Desk window's Undo.
  const undo = e.undo ? ` data-undo-repo="${esc(e.repo)}" data-undo-lever="${esc(e.lever)}"` : '';
  const html = (d) => `<details class="ce" id="change-${esc(e.id)}" data-kind="${esc(e.kind)}" data-repos="${esc(entryRepos(e).join(' '))}"${ba ? ' data-ba' : ''}${undo}><summary><span class="w num">${esc(clock(e.at, tz))}</span><span class="kind">${esc(KIND_LABEL[e.kind] ?? 'Change')}</span><span class="note repo">${esc(clip(e.repo))}</span><span class="t">${esc(clip(e.title))}</span><span class="r">${right}</span></summary><div class="cd">${d}</div></details>`;
  const full = html(detail);
  // Whatever a change holds, it takes at most ENTRY_BYTES of a page, so a page of them stays under 300 KB.
  return Buffer.byteLength(full) <= ENTRY_BYTES ? full : html('<p class="note">Too long to show here: desk-changes lists it in full.</p>');
}

// The repos one change is in, for the Changes page's repo filter: a settings change's every repo, and
// none for a change to every repo, which every repo's filter keeps.
export const entryRepos = (e) => (e.repos ?? (e.repo && e.repo !== 'every repo' ? [e.repo] : [])).map(String);

// The bytes one change takes on a Changes page in time zone `tz` as of `nowMs`: changes-slices.mjs
// splits a busy week by it.
export const changeBytes = (e, tz, nowMs) => Buffer.byteLength(entryHtml(e, { tz, window_days: 7 }, nowMs));

const SHOWN_PER_DAY = 5;
function changesBody(page, pages, nowMs) {
  const today = page.to_day;
  const chips = [['', 'All', page.counts.all], ['lever', 'Lever', page.counts.lever], ['pr', 'PR', page.counts.pr], ['settings', 'Settings', page.counts.settings], ['claude', 'Claude version', page.counts.claude]]
    .filter(([k, , n]) => k === '' || n).map(([k, l, n], i) => `<button type="button" data-pick-kind="${k}" aria-pressed="${i === 0}">${l}${k ? ` <span class="c">${n}</span>` : ''}</button>`).join('');
  // A busy week split across pages (changes-slices.mjs PAGE_BYTES) names which part this page is.
  const range = `${dayLabel(page.from_day)} to ${dayLabel(page.to_day)}${page.parts > 1 ? `, part ${page.part} of ${page.parts}` : ''}`;
  // The repo filter lists every repo with a change in the window (changes-slices.mjs), or, on a page
  // built before it did, every repo on this page.
  const repos = page.repos ?? [...new Set(page.days.flatMap((d) => d.entries.flatMap(entryRepos)))].sort();
  const repoPick = repos.length ? `<select class="rsel" data-pick-repo aria-label="Repo"><option value="">All repos</option>${repos.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</select>` : '';
  const head = `<div class="thead">${repoPick}<div class="seg" role="group" aria-label="Kind of change">${chips}</div><label class="chk"><input type="checkbox" data-only-ba> Only changes with a before-and-after</label><span class="note end">${plural(page.counts.all, 'change')} · ${esc(range)} · newest first</span></div>`
    + '<p class="note">A before-and-after is not a test: other changes landed in the same days.</p>';
  const days = page.days.map((d) => {
    const label = d.day === today && (page.week ?? page.page) === 1 ? `Today, ${dayLabel(d.day)}` : dayLong(d.day);
    const many = d.entries.length > SHOWN_PER_DAY;
    const prs = d.counts?.pr ?? 0;
    const sub = many ? ` <span class="note">· ${d.entries.length} changes${prs ? `, ${prs} of them PRs` : ''}</span>` : '';
    const shown = d.entries.slice(0, SHOWN_PER_DAY).map((e) => entryHtml(e, page, nowMs)).join('');
    const rest = d.entries.slice(SHOWN_PER_DAY);
    const restLabel = rest.every((e) => e.kind === 'pr') ? plural(rest.length, 'PR') : `${rest.length} more`;
    const more = rest.length ? `<details class="more"><summary class="lnk" data-place="more-${esc(d.day)}">Show ${esc(restLabel)} from ${esc(dayLabel(d.day))}</summary>${rest.map((e) => entryHtml(e, page, nowMs)).join('')}</details>` : '';
    return `<section class="card day" aria-label="${esc(label)}"><h2 class="dh">${esc(label)}${sub}</h2>${shown}${more}</section>`;
  }).join('');
  const body = page.days.length ? `${days}<p class="empty note ch-none" hidden>No change on this page matches these filters.</p>` : `<div class="card day"><p class="empty note">Nothing changed how desk works between ${esc(range)}.</p></div>`;
  const pager = `<nav class="pager" aria-label="Pages of changes"><span class="note">Page ${page.page} of ${page.pages}</span><span class="end"></span>${page.page > 1 ? `<a class="btn out sm" href="${changesFile(page.page - 1)}">Newer</a>` : '<span class="btn out sm dis" aria-disabled="true">Newer</span>'}${page.page < page.pages ? `<a class="btn out sm" href="${changesFile(page.page + 1)}">Older</a>` : '<span class="btn out sm dis" aria-disabled="true">Older</span>'}</nav>`;
  return `${notes(page)}${head}${body}${pager}`;
}

// ---- the change list's words, shared with changes-slices.mjs ----------------------------------------------------
const you = (e) => e.actor && !['controller', 'supervisor', 'desk'].includes(e.actor);
export function changeWhat(e) {
  // A change the view merged from one per lever names every lever it was recorded for.
  const many = (e.levers?.length ?? 0) > 1;
  const lever = many ? andList(e.levers) : e.lever ?? 'a lever';
  const where = e.repo && e.repo !== '*' ? ` in ${e.repo}` : '';
  switch (e.kind) {
    case 'transition':
      if (e.to === 'trial') return `Started testing ${lever}${where}`;
      if (KEPT.includes(e.to)) return `Kept ${lever}${where}`;
      if (e.to === 'paused') return `Paused ${lever}${where}`;
      if (['off', 'reverted', 'none'].includes(e.to)) return `Turned off ${lever}${where}`;
      return `${cap(lever)}${where} moved from ${e.from ?? 'unknown'} to ${e.to ?? 'unknown'}`;
    case 'trip': return `Turned off ${lever}${where}`;
    case 'ramp': return `${cap(lever)} now on for ${typeof e.to === 'number' ? `${Math.round(e.to * 100)}%` : e.to ?? 'more'} of${where ? where.replace(' in ', ' ') : ''} tickets`;
    case 'override': return `${you(e) ? 'You' : 'Someone'} set ${lever}${e.to ? ` to ${e.to}` : ' by hand'}${where}`;
    case 'freeze': return `Trials frozen${where || ' in every repo'}`;
    case 'thaw': return `Trials thawed${where || ' in every repo'}`;
    case 'row_change': return `The levers row${where} changed${e.from != null && e.to != null ? ` from ${e.from} to ${e.to}` : ''}`;
    case 'fp_reset': return many ? `The code of ${lever} changed${where}, so their evidence started again` : `${cap(lever)}’s code changed${where}, so its evidence started again`;
    case 'evidence_incomplete': return `Evidence for ${lever}${where} was incomplete`;
    default: return `${cap(e.kind ?? 'change')}${e.lever ? ` to ${lever}` : ''}${where}`;
  }
}
// A Claude Code version change in words, each version without the " (Claude Code)" `claude --version` adds.
const bare = (v) => String(v).replace(/\s*\(Claude Code\)$/, '');
export const claudeTitle = (e) => (e.from ? `Claude Code ${bare(e.from)} to ${bare(e.to)}` : `Claude Code ${bare(e.to)}`);

// ---- styles -----------------------------------------------------------------------------------------------
const CSS = `
:root{--font-sans:"Geist","Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;--font-mono:"Geist Mono","JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;--radius:6px;--background:#ffffff;--foreground:#09090b;--card:#ffffff;--muted:#f4f4f5;--muted-fg:#6b6b73;--subtle:#fafafa;--border:#e4e4e7;--ring:#a1a1aa;--focus:#52525b;--primary:#18181b;--primary-fg:#fafafa;--sh-sm:0 1px 2px rgba(9,9,11,.06);--run:#2563eb;--run-bg:#eff6ff;--run-bd:#bfdbfe;--needs:#b45309;--needs-solid:#f59e0b;--needs-bg:#fffbeb;--needs-bd:#fcd34d;--done:#15803d;--done-bg:#f0fdf4;--done-bd:#bbf7d0;--fail:#b91c1c;--fail-bg:#fef2f2;--fail-bd:#fecaca;--chart-now:#18181b;--chart-before:#a1a1aa;--chart-grid:#ececef;--chart-axis:#a1a1aa}
@media (prefers-color-scheme: dark){:root{--background:#09090b;--foreground:#fafafa;--card:#0e0e10;--muted:#1d1d21;--muted-fg:#a1a1aa;--subtle:#0e0e10;--border:#27272a;--ring:#71717a;--focus:#a1a1aa;--primary:#fafafa;--primary-fg:#18181b;--run:#60a5fa;--run-bg:rgba(59,130,246,.12);--run-bd:rgba(96,165,250,.35);--needs:#fbbf24;--needs-bg:rgba(245,158,11,.09);--needs-bd:rgba(251,191,36,.38);--done:#4ade80;--done-bg:rgba(34,197,94,.10);--done-bd:rgba(74,222,128,.32);--fail:#f87171;--fail-bg:rgba(239,68,68,.10);--fail-bd:rgba(248,113,113,.38);--chart-now:#fafafa;--chart-before:#71717a;--chart-grid:#1f1f23;--chart-axis:#71717a}}
*{box-sizing:border-box}
body{margin:0;background:var(--background);color:var(--foreground);font:400 14px/20px var(--font-sans);-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}
a{color:var(--foreground)}
h1,h2,h3,p{margin:0}
[hidden]{display:none!important}
[id]{scroll-margin-top:16px}
.page{max-width:1048px;margin:0 auto}
.ic{width:16px;height:16px;flex:none}.ic.sm{width:14px;height:14px}
.mono{font-family:var(--font-mono)}.muted{color:var(--muted-fg)}.num{font-variant-numeric:tabular-nums}.b5{font-weight:500}
.sr{position:absolute;left:-9999px}
.end{margin-left:auto}
.ph{min-height:56px;display:flex;align-items:center;gap:12px;padding:8px 24px;flex-wrap:wrap}
.ph h1{font-size:18px;line-height:24px;font-weight:600;letter-spacing:-.015em;white-space:nowrap}
.ph .sub{font-size:13px;color:var(--muted-fg)}
.ph .end{display:flex;align-items:center;gap:8px}
.crumb{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted-fg)}
.crumb a{color:var(--muted-fg);text-decoration:none}.crumb a:hover{color:var(--foreground);text-decoration:underline;text-underline-offset:3px}
.crumb h1{font:600 18px/24px var(--font-mono);color:var(--foreground)}
.stamp{font-size:12px;color:var(--muted-fg);white-space:nowrap;font-variant-numeric:tabular-nums}
.stamp.warn{color:var(--needs)}.stamp.s-fail{color:var(--fail)}
.utabs{display:flex;gap:20px;border-bottom:1px solid var(--border);padding:0 24px;overflow-x:auto}
.utabs a{height:40px;display:inline-flex;align-items:center;gap:6px;font-size:13.5px;font-weight:500;color:var(--muted-fg);position:relative;white-space:nowrap;text-decoration:none}
.utabs a:hover{color:var(--foreground)}
.utabs a.on{color:var(--foreground)}
.utabs a.on::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--foreground);border-radius:2px}
.utabs .c,.seg .c{font-size:11.5px;color:var(--muted-fg);font-variant-numeric:tabular-nums;font-weight:500}
.banner{min-height:40px;display:flex;align-items:center;gap:10px;padding:8px 24px;font-size:13px;border-bottom:1px solid var(--border);flex-wrap:wrap}
.banner.warn{background:var(--needs-bg);border-bottom-color:var(--needs-bd)}.banner.warn .ic{color:var(--needs)}
.banner.crit{background:var(--fail-bg);border-bottom-color:var(--fail-bd)}.banner.crit .ic{color:var(--fail)}
.banner .ba{margin-left:auto;font-size:12.5px}
#age-banner:empty{display:none}
.pb{padding:24px;display:flex;flex-direction:column;gap:24px}
body[data-age=old] .pb{opacity:.45}
.sec-h{display:flex;align-items:baseline;gap:12px;margin:0 0 12px;flex-wrap:wrap}
.sec-h h2{font-size:15px;line-height:22px;font-weight:600}
.sec-h .sub{font-size:13px;color:var(--muted-fg)}
.btn{height:36px;display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:0 14px;border-radius:var(--radius);font:500 14px/1 var(--font-sans);white-space:nowrap;border:1px solid transparent;cursor:pointer;text-decoration:none}
.btn.sm{height:32px;padding:0 12px;font-size:13px}.btn.xs{height:28px;padding:0 10px;font-size:12.5px}
.btn.out{background:var(--background);border-color:var(--border);color:var(--foreground);box-shadow:var(--sh-sm)}.btn.out:hover{background:var(--muted)}
.btn.dis{color:var(--muted-fg);cursor:default;box-shadow:none}
.btn:focus-visible,.utabs a:focus-visible,a:focus-visible,summary:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.lnk{color:var(--foreground);text-decoration:underline;text-underline-offset:3px;text-decoration-color:var(--ring);font-weight:500;font-size:13px}
.lnk:hover{text-decoration-color:var(--foreground)}
kbd{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;border-radius:4px;border:1px solid var(--border);background:var(--muted);font:500 11px/1 var(--font-mono);color:var(--muted-fg)}
code{font-size:12.5px;background:var(--muted);padding:1px 5px;border-radius:4px}
.key{font-family:var(--font-mono);font-size:12px;background:var(--muted);padding:1px 6px;border-radius:4px}
.badge{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:var(--radius);font:500 12px/1 var(--font-sans);white-space:nowrap;border:1px solid transparent;font-variant-numeric:tabular-nums;flex:none}
.b-out{border-color:var(--border);color:var(--foreground)}.b-grey{background:var(--muted);color:var(--muted-fg);border-color:var(--border)}
.b-needs{background:var(--needs-bg);color:var(--needs);border-color:var(--needs-bd)}.b-run{background:var(--run-bg);color:var(--run);border-color:var(--run-bd)}
.b-done{background:var(--done-bg);color:var(--done);border-color:var(--done-bd)}.b-fail{background:var(--fail-bg);color:var(--fail);border-color:var(--fail-bd)}
.badges{display:flex;flex-direction:column;gap:4px;align-items:flex-start}
.g{font-family:var(--font-mono);font-weight:600}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block;flex:none}.dot.run{background:var(--run)}
.s-done{color:var(--done)}.s-fail{color:var(--fail)}.s-needs{color:var(--needs)}.s-grey{color:var(--muted-fg)}
.card{background:var(--card);border:1px solid var(--border);border-radius:8px}
.note{font-size:12.5px;line-height:18px;color:var(--muted-fg)}
.inote{display:flex;align-items:flex-start;gap:10px;padding:10px 14px;border:1px solid var(--border);border-radius:8px;background:var(--subtle);font-size:13px;line-height:19px}
.warn-note{background:var(--needs-bg);border-color:var(--needs-bd)}
.note-path{display:block;font-size:12px;margin-top:2px;color:var(--muted-fg)}
.verdict{display:flex;flex-direction:column;gap:10px;padding:20px 20px 18px;border:1px solid var(--border);border-radius:8px;background:var(--card)}
.verdict .top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.verdict h2{font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.015em;max-width:62ch}
.verdict p{font-size:14px;line-height:21px;color:var(--muted-fg);max-width:72ch}
.verdict .lead{color:var(--foreground)}
.verdict .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
.asks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.asks li{display:flex;gap:8px;font-size:14px;line-height:21px}
.checks{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column;gap:2px}
.checks li{display:block;font-size:12.5px;line-height:18px;color:var(--muted-fg);overflow-wrap:anywhere}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
.tile{padding:16px;display:flex;flex-direction:column;gap:6px;min-height:136px;text-decoration:none;color:inherit}
.tile:hover{border-color:var(--ring)}
.tile .lb,.stat .lb,.cell .lb{font-size:13px;font-weight:500;color:var(--muted-fg)}
.tile .v{font-size:30px;line-height:36px;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.st{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:500}
.tile .cmp{font-size:12.5px;line-height:18px;color:var(--muted-fg);font-variant-numeric:tabular-nums}
.tile.bad,.tcard.bad{border-color:var(--fail-bd);box-shadow:inset 3px 0 0 var(--fail)}
.chart{padding:16px 16px 12px;display:flex;flex-direction:column;gap:8px}
.ch{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.ch h3{font-size:14px;line-height:20px;font-weight:600}
.ch .sub{font-size:12.5px;color:var(--muted-fg)}
.csvg{display:block;height:auto}
.csvg .grid{stroke:var(--chart-grid)}.csvg .axis{stroke:var(--chart-axis)}.csvg .divider{stroke:var(--border)}
.csvg .base{stroke:var(--chart-before);stroke-width:1.5}.csvg .lim{stroke:var(--fail);stroke-width:1.5;stroke-dasharray:5 4}
.csvg .now{fill:none;stroke:var(--chart-now);stroke-width:2.5;stroke-linejoin:round}
.csvg .pt{fill:var(--chart-now)}.csvg .pt.sofar{fill:var(--background);stroke:var(--chart-now);stroke-width:2}
.csvg .mline{stroke:#71717a;stroke-dasharray:3 3}
.csvg .hatch-line{fill:var(--chart-grid)}
.csvg .tl{font:11px var(--font-sans);fill:var(--muted-fg)}.csvg .tnote{fill:var(--muted-fg)}.csvg .tlim{fill:var(--fail)}.csvg .tcap{font-size:11px}
.csvg .mkg rect{fill:var(--background);stroke:#71717a}.csvg .mkg text{font:600 11px var(--font-sans);fill:#3f3f46}
.csvg .mkg.lev rect{fill:var(--primary);stroke:var(--primary)}.csvg .mkg.lev text{fill:var(--primary-fg)}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--muted-fg);align-items:center}
.legend span{display:inline-flex;align-items:center;gap:6px}
.sw{width:18px;height:0;border-top:2px solid var(--chart-now);display:inline-block}
.sw.before{border-top:1.5px solid var(--chart-before)}
.sw.sofar{width:9px;height:9px;border:2px solid var(--chart-now);border-radius:50%;background:var(--background)}
.sw.nodata{width:18px;height:10px;border:0;background:repeating-linear-gradient(45deg,var(--chart-grid) 0 2px,transparent 2px 4.2px);outline:1px solid var(--border)}
.mk{min-width:20px;height:20px;padding:0 6px;border-radius:10px;border:1px solid #71717a;background:var(--background);display:inline-flex;align-items:center;justify-content:center;font:600 11px/1 var(--font-sans);color:#3f3f46;font-variant-numeric:tabular-nums;flex:none}
.mk.lev{background:var(--primary);border-color:var(--primary);color:var(--primary-fg)}
.mkl{display:flex;flex-direction:column;gap:2px;border-top:1px solid var(--border);margin:4px -16px 0;padding:10px 16px 0}
.mkl a{display:flex;align-items:center;gap:10px;font-size:13px;line-height:18px;padding:5px 6px;border-radius:6px;text-decoration:none}
.mkl a:hover{background:var(--muted)}
.mkl .when{margin-left:auto;font-size:12px;color:var(--muted-fg);font-variant-numeric:tabular-nums;white-space:nowrap}
.rng{display:inline-flex;border:1px solid var(--border);border-radius:6px;overflow:hidden;height:28px;box-shadow:var(--sh-sm);flex:none}
.rng button{border:0;background:var(--background);padding:0 10px;font:500 12.5px/1 var(--font-sans);color:var(--muted-fg);cursor:pointer;white-space:nowrap}
.rng button+button{border-left:1px solid var(--border)}
.rng button[aria-checked="true"]{background:var(--muted);color:var(--foreground)}
.rng.lg{height:32px}.rng.lg button{padding:0 12px;font-size:13px}
.rng.repos{flex:0 1 auto;max-width:100%;overflow-x:auto}
.rng.repos a{display:inline-flex;align-items:center;flex:none;padding:0 12px;background:var(--background);font:500 13px/1 var(--font-sans);color:var(--muted-fg);text-decoration:none;white-space:nowrap}
.rng.repos a+a{border-left:1px solid var(--border)}
.rng.repos a[aria-current="page"]{background:var(--muted);color:var(--foreground)}
.rng.repos a:focus-visible{outline-offset:-2px}
.list{display:flex;flex-direction:column}
.li{display:grid;grid-template-columns:96px 96px minmax(0,1fr) auto;align-items:center;gap:12px;min-height:44px;padding:8px 16px;border-bottom:1px solid var(--border);font-size:13px;text-decoration:none}
.li:last-child{border-bottom:0}
.li:hover{background:color-mix(in srgb,var(--muted) 60%,transparent)}
.li .t{font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.li .w,.hrow .w{font-size:12px;color:var(--muted-fg);font-variant-numeric:tabular-nums;white-space:nowrap}
.li .ef{font-size:12.5px;color:var(--muted-fg);white-space:nowrap}
.li-empty{padding:12px 16px;font-size:13px}
.kind{display:inline-flex;align-items:center;height:20px;padding:0 6px;border-radius:4px;font:500 11.5px/1 var(--font-sans);color:var(--muted-fg);background:var(--muted);justify-self:start;white-space:nowrap}
.fold{border:1px solid var(--border);border-radius:8px;background:var(--card)}
.fold summary{list-style:none;display:flex;align-items:center;gap:10px;min-height:48px;padding:12px 16px;cursor:pointer;font-size:14px;flex-wrap:wrap}
.fold summary::-webkit-details-marker{display:none}
.fold summary:hover{background:var(--subtle)}
.fold summary .t{font-weight:600}.fold summary .hd{color:var(--muted-fg);font-size:13px}
.fold summary .cue{margin-left:auto;font-size:13px;font-weight:500;color:var(--muted-fg)}
.fold[open] .chev{transform:rotate(90deg)}
.fold-hide,.fold[open] .fold-show{display:none}.fold[open] .fold-hide{display:inline}
.fold .fb{padding:12px 16px 16px;font-size:13.5px;line-height:21px;border-top:1px solid var(--border)}
.tbox{overflow-x:auto;border:1px solid var(--border);border-radius:8px}
.ltable{width:100%;min-width:900px;border-collapse:collapse;font-size:13px}
.ltable th,.dtable th{font-weight:500;text-align:left}
.ltable thead th,.dtable thead th{height:36px;padding:0 12px;color:var(--muted-fg);font-size:12.5px;border-bottom:1px solid var(--border)}
.ltable thead th:first-child,.ltable td:first-child,.ltable .grp th{padding-left:16px}
.ltable .c-lever{width:300px}.ltable .c-status{width:168px}.ltable .c-tix{width:220px}.ltable .c-chev{width:40px}
.ltable td{padding:10px 12px;border-bottom:1px solid var(--border);vertical-align:middle}
.ltable tr.hot{background:color-mix(in srgb,var(--muted) 60%,transparent)}
.ltable .grp th,.dtable .grp th{height:34px;padding:0 16px;background:var(--subtle);font-size:13px;font-weight:600;border-bottom:1px solid var(--border)}
.ltable .grp .n4,.dtable .n4{font-weight:400}
.lname{font:600 13px/18px var(--font-mono);text-decoration:none}
.lname:hover{text-decoration:underline;text-underline-offset:3px;text-decoration-color:var(--ring)}
.ltable .chev{text-align:center;color:var(--muted-fg)}.ltable .chev a{color:var(--muted-fg)}
.ltable tbody tr:last-child td{border-bottom:0}
.prog{display:flex;align-items:center;gap:8px;margin-top:4px}
.bar{height:6px;width:88px;border-radius:999px;background:var(--muted);overflow:hidden;position:relative;display:block;flex:none}
.bar i{position:absolute;left:0;top:0;bottom:0;border-radius:inherit;display:block}
.bar i.run{background:var(--run)}.bar i.ok{background:var(--done)}.bar i.grey{background:var(--ring)}
.dtable{width:100%;border-collapse:collapse;font-size:13px}
.dtable td,.dtable tbody th{padding:10px 16px;border-bottom:1px solid var(--border);vertical-align:top;text-align:left;font-weight:400}
.dtable .n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.dtable thead th:first-child{padding-left:16px}
[aria-labelledby=t-idle] .dtable th{white-space:nowrap}
[aria-labelledby=wm] .tgrid{grid-template-columns:minmax(0,1fr)}
[aria-labelledby=wm] .dtable th:first-child{min-width:130px;overflow-wrap:break-word}
[aria-labelledby=t-admitted] .dtable td{padding:10px 12px}
[aria-labelledby=t-admitted] .dtable thead .n{white-space:normal}
.dtable tbody tr:last-child td,.dtable tbody tr:last-child th{border-bottom:0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px;margin-top:6px}
.stat{display:flex;flex-direction:column;gap:2px}
.stat .sv{font-size:20px;line-height:28px;font-weight:600;font-variant-numeric:tabular-nums}
.stat .sv small{font-size:13px;font-weight:500;color:var(--muted-fg)}
.decide{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--needs-bd);background:var(--needs-bg);border-radius:8px}
.decide h3{font-size:15px;font-weight:600}
.decide-why{font-size:13px;line-height:1.5;max-width:860px}
.choices{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:12px}
.choice{display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--border);border-radius:6px;background:var(--card)}
.stack4{display:flex;flex-direction:column;gap:4px}
.choice-h{font-size:14px;font-weight:600}.choice-d{font-size:13px;line-height:1.45;color:var(--muted-fg)}
.choice-cmd{display:flex;align-items:center;gap:8px;margin-top:auto}
.cmd{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;padding:7px 10px}
.hrow{display:grid;grid-template-columns:120px minmax(0,1fr);gap:12px;padding:10px 16px;border-bottom:1px solid var(--border);font-size:13px}
.hrow:last-child{border-bottom:0}
.thead{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.lrow{justify-content:flex-end}
.tgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.tcard{padding:16px 16px 0;display:flex;flex-direction:column;gap:8px;min-width:0}
.tcard .ch h3{font-size:14px}
.cells{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid var(--border);margin:4px -16px 0}
.cell{display:flex;flex-direction:column;gap:2px;padding:10px 16px;border-right:1px solid var(--border)}
.cell:last-child{border-right:0}
.cv{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums}
.reading{padding:16px;gap:10px}.reading p{font-size:13px;line-height:20px;color:var(--muted-fg)}
.reading h3{font-size:14px;font-weight:600}
.gaps{margin:0;padding-left:18px;font-size:13px;line-height:20px;color:var(--muted-fg)}
.mlist{padding:0 16px 10px}.mlist .mkl{border-top:0;margin-top:0}
.seg{display:inline-flex;border:1px solid var(--border);border-radius:6px;overflow:hidden;box-shadow:var(--sh-sm)}
.seg button{border:0;background:var(--background);height:32px;padding:0 12px;font:500 13px/1 var(--font-sans);color:var(--muted-fg);cursor:pointer;white-space:nowrap}
.seg button+button{border-left:1px solid var(--border)}
.seg button[aria-pressed="true"]{background:var(--muted);color:var(--foreground)}
.chk{display:inline-flex;align-items:center;gap:8px;font-size:13px}
.rsel{height:32px;border:1px solid var(--border);border-radius:6px;background:var(--background);color:var(--foreground);padding:0 8px;font:500 13px/1 var(--font-sans);box-shadow:var(--sh-sm);cursor:pointer}
.day{overflow:hidden}
.dh{font-size:13px;font-weight:600;padding:10px 16px;background:var(--subtle);border-bottom:1px solid var(--border)}
.ce{border-bottom:1px solid var(--border)}
.day>.ce:last-child,.more .ce:last-child{border-bottom:0}
.ce summary{list-style:none;display:grid;grid-template-columns:52px 104px 110px minmax(0,1fr) auto 16px;align-items:center;gap:12px;min-height:44px;padding:8px 16px;cursor:pointer;font-size:13px}
.ce summary::-webkit-details-marker{display:none}
.ce summary:hover{background:color-mix(in srgb,var(--muted) 60%,transparent)}
.ce summary .w{color:var(--muted-fg)}
.ce summary .t{font-weight:500;min-width:0}
.ce summary .r{display:flex;gap:10px;align-items:center;white-space:nowrap}
.ce summary::after{content:"";width:6px;height:6px;margin-left:3px;border-right:1.75px solid var(--muted-fg);border-bottom:1.75px solid var(--muted-fg);transform:rotate(-45deg)}
.ce[open] summary::after{transform:rotate(45deg)}
.cd{padding:0 16px 14px 194px;display:flex;flex-direction:column;gap:8px;font-size:13px}
.bxs{display:grid;grid-template-columns:repeat(2,minmax(0,300px));gap:12px}
.bx{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border:1px solid var(--border);border-radius:6px}
.bx.open{border-style:dashed}
.bv{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums}
.srows{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
.more>summary{display:block;padding:10px 16px 12px 194px;cursor:pointer;list-style:none}
.more>summary::-webkit-details-marker{display:none}
.more[open]>summary{display:none}
.empty{padding:12px 16px}
.pager{display:flex;align-items:center;gap:8px}
@media (max-width:760px){
.ph,.utabs,.banner{padding-left:16px;padding-right:16px}
.pb{padding:16px;gap:20px}
.tiles{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.tile .v{font-size:24px;line-height:30px}
.tgrid{grid-template-columns:1fr}
.li{grid-template-columns:minmax(0,1fr) auto;row-gap:2px}.li .t{grid-column:1/-1;white-space:normal}
.ce summary{grid-template-columns:44px minmax(0,1fr) auto 16px}.ce summary .kind,.ce summary .repo{display:none}
.cd,.more>summary{padding-left:16px}
.bxs{grid-template-columns:1fr}
.hrow{grid-template-columns:1fr;gap:2px}
}`;

// ---- the shell ------------------------------------------------------------------------------------------
// The page script: ages the page when it is opened and every minute after; switches every chart's range
// and keeps the choice for the next visit; copies a decision's command; filters the change list; sends
// a link to the single page's old sections to the page that now holds them, and a link to one change to
// the Changes page that holds it now: a change moves to a later page as newer ones land, so a Changes
// page without it asks the Overview, whose head lists each page's changes.
const SCRIPT = `(function () {
var ageWords = ${ageWords.toString()};
var pageAge = ${pageAge.toString()};
var esc = ${esc.toString()};
var bannerHtml = ${bannerHtml.toString()};
var changesFile = ${changesFile.toString()};
var head = JSON.parse(document.getElementById('levers-view').textContent);
var build = document.getElementById('levers-build');
var failed = build ? JSON.parse(build.textContent) : null;
var OLD = { 'lev-h': 'levers.html', 'tr-h': 'trends.html', 'ch-h': 'changes.html', 'asks-h': 'levers.html', 'handoffs-h': 'levers.html', 'values-h': 'levers.html', 'bench-h': 'levers.html' };
if (head.page === 'overview' && window.location && window.location.hash) {
  var h = decodeURIComponent(window.location.hash.slice(1));
  var to = (head.moved && head.moved[h]) || OLD[h] || null;
  if (!to && /^change-/.test(h)) {
    to = 'changes.html';
    for (var p = 0; p < (head.changes || []).length; p++) if (head.changes[p].indexOf(h.slice(7)) >= 0) to = changesFile(p + 1) + '#' + h;
  }
  var m = /^decide-(.+)-([^-]+)$/.exec(h);
  if (!to && m && head.levers) { for (var i = 0; i < head.levers.length; i++) if (h.indexOf('decide-' + head.levers[i].replace(/[^A-Za-z0-9_-]/g, '-') + '-') === 0) to = 'lever-' + head.levers[i].replace(/[^A-Za-z0-9_-]/g, '-') + '.html#' + h; }
  if (to) { window.location.replace(to); return; }
}
if (head.page === 'changes' && window.location && /^#change-/.test(window.location.hash) && !document.getElementById(decodeURIComponent(window.location.hash.slice(1)))) {
  window.location.replace('index.html' + window.location.hash);
  return;
}
var banner = document.getElementById('age-banner');
var stamp = document.getElementById('stamp');
function tick() {
  var a = pageAge(head.generated_at, Date.now());
  document.getElementById('age-words').textContent = a.words;
  document.getElementById('built-at').textContent = a.state === 'old' ? stamp.getAttribute('data-since') : stamp.getAttribute('data-clock');
  stamp.className = 'stamp' + (a.state === 'old' ? ' s-fail' : a.state === 'stale' ? ' warn' : '');
  banner.innerHTML = bannerHtml(a, banner.getAttribute('data-since'), failed, Date.now(), head.supervisors, banner.getAttribute('data-clock'));
  document.body.setAttribute('data-age', a.state);
}
tick();
setInterval(tick, 60000);
var KEY = 'desk-levers-range';
function range(want) {
  Array.prototype.forEach.call(document.querySelectorAll('[data-range-view]'), function (el) { el.hidden = el.getAttribute('data-range-view') !== want; });
  Array.prototype.forEach.call(document.querySelectorAll('[data-range]'), function (b) { b.setAttribute('aria-checked', String(b.getAttribute('data-range') === want)); });
}
var kept = null;
try { kept = window.localStorage.getItem(KEY); } catch (e) { kept = null; }
if (kept === 'wbr' || kept === 'days') range(kept);
Array.prototype.forEach.call(document.querySelectorAll('[data-range]'), function (b) {
  b.addEventListener('click', function () {
    var want = b.getAttribute('data-range');
    range(want);
    try { window.localStorage.setItem(KEY, want); } catch (e) { /* the choice holds for this visit */ }
  });
});
var copies = document.querySelectorAll('[data-copy]');
Array.prototype.forEach.call(copies, function (b) {
  b.addEventListener('click', function () {
    var copied = function () {
      Array.prototype.forEach.call(copies, function (x) {
        x.textContent = x === b ? 'Copied' : 'Copy';
        x.setAttribute('aria-label', x === b ? 'Copied' : x.getAttribute('data-label'));
      });
    };
    var select = function () {
      var r = document.createRange();
      r.selectNodeContents(b.parentNode.querySelector('code'));
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(b.getAttribute('data-copy')).then(copied, select);
    else select();
  });
});
var pick = { kind: '', ba: false, repo: '' };
function apply() {
  Array.prototype.forEach.call(document.querySelectorAll('.ce'), function (el) {
    var k = el.getAttribute('data-kind');
    var rs = (el.getAttribute('data-repos') || '').split(' ').filter(Boolean);
    el.hidden = !!((pick.kind && k !== pick.kind) || (pick.ba && el.getAttribute('data-ba') === null) || (pick.repo && rs.length && rs.indexOf(pick.repo) < 0));
  });
  var none = document.querySelector('.ch-none');
  if (none) none.hidden = Array.prototype.some.call(document.querySelectorAll('.ce'), function (el) { return !el.hidden; });
}
var kinds = document.querySelectorAll('[data-pick-kind]');
Array.prototype.forEach.call(kinds, function (b) {
  b.addEventListener('click', function () {
    pick.kind = b.getAttribute('data-pick-kind');
    Array.prototype.forEach.call(kinds, function (x) { x.setAttribute('aria-pressed', String(x === b)); });
    apply();
  });
});
var only = document.querySelector('[data-only-ba]');
if (only) only.addEventListener('change', function () { pick.ba = only.checked; apply(); });
var repo = document.querySelector('[data-pick-repo]');
if (repo) repo.addEventListener('change', function () { pick.repo = repo.value; apply(); });
function reveal() {
  var id = decodeURIComponent(window.location.hash.slice(1));
  for (var el = id && document.getElementById(id); el; el = el.parentElement) if (el.tagName === 'DETAILS') el.open = true;
}
if (window.addEventListener) { window.addEventListener('hashchange', reveal); reveal(); }
})();`;

// JSON inlined so it cannot close its script element: `<` and the two JavaScript line separators
// become \\u escapes.
const UNSAFE = new RegExp(`[<${String.fromCharCode(0x2028, 0x2029)}]`, 'g');
const inlineJson = (v) => JSON.stringify(v).replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const TABS = [['overview', 'index.html', 'Overview'], ['levers', 'levers.html', 'Levers'], ['trends', 'trends.html', 'Trends'], ['changes', 'changes.html', 'Changes']];

// One page: the Levers header with the build time, the tabs with `tab` marked, the banner and `body`.
// `head` is what the page's script reads: the build time, the time zone, each repo's supervisor
// heartbeat and the levers (for old links); the Overview's carries the desk-q line's state too.
// The build's time as a page's header and banner word it: `clock` alone, `since` with its day, and each
// repo's supervisor heartbeat as of the build.
function stampOf(view) {
  const tz = view.tz ?? 'UTC';
  const ok = !Number.isNaN(Date.parse(view.generated_at));
  return {
    since: ok ? since(view.generated_at, tz) : 'an unknown time', clock: ok ? clock(view.generated_at, tz) : DASH,
    sups: (view.repos ?? []).map((r) => ({ repo: r.name, as_of: r.supervisor?.as_of ?? null, clock: r.supervisor?.as_of && !Number.isNaN(Date.parse(r.supervisor.as_of)) ? clock(r.supervisor.as_of, tz) : null })),
  };
}

const SUB = 'Ways desk tries to make tickets cheaper, and whether they work.';

// A page's header as of `now`, for the static page and the Desk window alike.
function headOf(view, { now, failed = null }) {
  const age = pageAge(view.generated_at, now);
  const st = stampOf(view);
  const levers = view.panels?.board?.levers ?? [];
  return {
    age, st, names: levers.map((l) => l.lever), built: age.state === 'old' ? st.since : st.clock,
    banner: bannerHtml(age, esc(st.since), failed, now, st.sups, esc(st.clock)),
    counts: { levers: String(levers.length), changes: '7 days' },
    stamp_class: age.state === 'old' ? ' s-fail' : age.state === 'stale' ? ' warn' : '',
  };
}

// What the Desk window draws around a page's body, as the static page's header words it as of `now`:
// { age, built (the header's "Built <time>"), banner (the one banner's HTML, `failed` as failureNote words
// it), levers (the Levers tab's count), counts (each tab's count), stamp_class (the stamp's class after
// `stamp`), sub (the line beside the title) }.
export function deskHead(view, { now, failed = null }) {
  const h = headOf(view, { now, failed });
  return { age: h.age, built: h.built, banner: h.banner, banner_kind: bannerKind(h.banner), levers: h.names.length, counts: h.counts, stamp_class: h.stamp_class, sub: SUB };
}
// Which banner bannerHtml drew, read from it, so the Desk window shows the same one in its own words:
// 'failed', 'old', 'stale' or null.
const bannerKind = (html) => (!html ? null : html.includes('class="banner crit"') ? 'old' : html.includes('couldn’t update') ? 'failed' : 'stale');

function shell(view, { page, tab, title, crumb = null, body, now, extraHead = {} }) {
  const tz = view.tz ?? 'UTC';
  const h = headOf(view, { now });
  const { age, counts: count, stamp_class: stampCls } = h;
  const { since: sinceText, clock: clockText, sups } = h.st;
  const head = { v: view.v, page, generated_at: view.generated_at, tz, supervisors: sups, levers: h.names, ...extraHead };
  const tabs = TABS.map(([k, href, label]) => `<a href="${href}"${k === tab ? ' class="on" aria-current="page"' : ''}>${label}${count[k] ? ` <span class="c">${count[k]}</span>` : ''}</a>`).join('');
  const titleHtml = crumb
    ? `<div class="crumb"><a href="levers.html">Levers</a><span aria-hidden="true">›</span><h1>${esc(crumb.name)}</h1>${crumb.badges}</div>`
    : `<h1>Levers</h1><span class="sub">${SUB}</span>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<title>Levers · ${esc(title)}</title>
<style>${CSS}</style>
</head>
<body data-age="${age.state}">
<div class="page">
<header class="ph">${titleHtml}<div class="end"><span class="stamp${stampCls}" id="stamp" data-clock="${esc(clockText)}" data-since="${esc(sinceText)}">Built <span id="built-at">${esc(h.built)}</span> · <span id="age-words">${esc(age.words)}</span></span></div></header>
<nav class="utabs" aria-label="Levers pages">${tabs}</nav>
<div id="age-banner" data-since="${esc(sinceText)}" data-clock="${esc(clockText)}">${h.banner}</div>
<main id="page-body" class="pb">
${body}
</main>
</div>
<script type="application/json" id="levers-view">${inlineJson(head)}</script>
<script type="application/json" id="levers-build">null</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

// Every page for a view model, aged as of `now` (the build's own time unless given), by file name:
// index.html, levers.html, lever-<name>.html for each lever, trends.html, trends-<repo>.html for each repo,
// changes.html and changes-<n>.html for each older page. Each page is rendered from its own slice.
// The build's time in ms, which the pages age a change's after side by: `now` where it has none.
const builtMs = (view, now) => (Number.isNaN(Date.parse(view.generated_at)) ? now : Date.parse(view.generated_at));

// One page's parts, drawn from its slice `s` (overview, levers, lever, trends or a changes page): its tab,
// title, the crumb a lever's page carries ({ name, badges }) and its body's HTML. `changes` are the Changes
// slices, page 1 first (the Overview's last five read them). The static pages and desk-ui's
// GET /api/levers/<page> both draw a page with this, so the two never disagree.
export function pageParts(page, s, { view, changes = [], now = Date.parse(view.generated_at) }) {
  const built = builtMs(view, now);
  if (page === 'overview') return { tab: 'overview', title: 'Overview', crumb: null, body: overviewBody(s, changes, view, built) };
  if (page === 'levers') return { tab: 'levers', title: 'Levers', crumb: null, body: leversBody(s, view) };
  if (page === 'lever') {
    const needs = leverItems(view.panels.waiting?.items).some((w) => w.lever === s.lever);
    return { tab: 'levers', title: s.lever, crumb: { name: s.lever, badges: modeBadges(s.cells ?? [], needs, view.tz ?? 'UTC') }, body: leverBody(s, view) };
  }
  if (page === 'trends') return { tab: 'trends', title: s.repo ? `Trends, ${s.repo}` : 'Trends', crumb: null, body: trendsBody(s) };
  if (page === 'changes') return { tab: 'changes', title: s.page === 1 ? 'Changes' : `Changes, page ${s.page}`, crumb: null, body: changesBody(s, changes, built) };
  throw new Error(`no Levers page ${page}`);
}

export function renderPages(view, { now = Date.parse(view.generated_at) } = {}) {
  const built = builtMs(view, now);
  const ch = changesSlices(view, { now: built });
  const parts = (page, s) => pageParts(page, s, { view, changes: ch, now });
  const out = {};
  out['index.html'] = shell(view, { page: 'overview', ...parts('overview', overviewSlice(view)), now, extraHead: { line: { state: view.line?.state ?? null }, moved: movedAnchors(view), changes: ch.map((p) => p.days.flatMap((d) => d.entries.map((e) => e.id))) } });
  out['levers.html'] = shell(view, { page: 'levers', ...parts('levers', leversSlice(view)), now });
  for (const l of view.panels.board?.levers ?? []) out[leverFile(l.lever)] = shell(view, { page: 'lever', ...parts('lever', leverSlice(view, l.lever)), now });
  for (const repo of [null, ...repoNames(view)]) out[trendsFile(repo)] = shell(view, { page: 'trends', ...parts('trends', trendsSlice(view, repo)), now });
  for (const p of ch) out[changesFile(p.page)] = shell(view, { page: 'changes', ...parts('changes', p), now });
  return out;
}

// Whether a file name is one of the Levers pages.
export const isPageFile = (f) => /^(index|levers|trends(-[A-Za-z0-9._-]+)?|changes(-\d+)?|lever-[A-Za-z0-9_-]+)\.html$/.test(f);

// A failed build as the banner words it: { at, ts, why }, `at` its time in `tz` and `ts` as ISO.
// `failed` is build.json's: { at, reason, limit_ms, error, where }, `reason` 'timeout' or 'error'; a
// timeout's `where` is already its sentence ("the build ran out of time after 2 minutes").
export function failureNote(failed, tz = 'UTC') {
  const at = Number.isNaN(Date.parse(failed.at)) ? 'an unknown time' : clock(failed.at, tz);
  const why = failed.reason === 'timeout' ? `${String(failed.where ?? 'the build ran out of time').replace(/^./, (c) => c.toUpperCase())}.`
    : failed.error?.file ? `It couldn’t read ${failed.where}.` : `The build stopped with an error: ${failed.where}.`;
  return { at, ts: failed.at, why };
}

// The head a page rendered by renderPages carries, or null where it has none that parses.
export function pageView(html) {
  try { return JSON.parse(/<script type="application\/json" id="levers-view">([^]*?)<\/script>/.exec(html)[1]); } catch { return null; }
}

// A page rendered by renderPages, marked with the builds that failed since it: its banner names the
// failure (`note`, as failureNote words it, or null to clear it), drawn as of `now`, and the rest is
// untouched.
export function withFailure(html, note, { now = Date.now() } = {}) {
  const head = pageView(html);
  const banner = /<div id="age-banner" data-since="([^"]*)" data-clock="([^"]*)">/.exec(html);
  const age = head ? pageAge(head.generated_at, now) : { state: 'fresh' };
  return html
    .replace(/<script type="application\/json" id="levers-build">[^<]*<\/script>/, () => `<script type="application/json" id="levers-build">${note ? inlineJson(note) : 'null'}</script>`)
    .replace(/(<div id="age-banner" data-since="[^"]*" data-clock="[^"]*">)(?:<div role="[^"]*" class="banner[^"]*">[^]*?<\/span><\/div>)?(<\/div>)/, (_, open, close) => `${open}${bannerHtml(age, banner?.[1] ?? '', note, now, head?.supervisors ?? [], banner?.[2] ?? '')}${close}`);
}
