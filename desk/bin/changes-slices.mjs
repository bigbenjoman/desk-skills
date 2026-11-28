// The Changes page's slices, written beside the view as view/changes-<n>.json: the change log
// (desk-changes.mjs: merged PRs, settings rows, Claude Code versions) and the lever changes, as pages of
// 7 calendar days in the view's time zone, page 1 ending today, each newest first.
//
// Only changes with an effect: a settings row whose value reads the same either side (`none` and no row
// read as empty) is left out, and several edits to one row in the same minute are one row with their
// count. In plain words: a PR is titled by its ticket's summary, or its own title with the
// conventional-commit prefix, PR number and key taken off; a settings value holding an email address, a
// Jira field id, a command or an absolute path is replaced by what it is; and every string in a page is
// scrubbed of those last. A figure desk does not have is null, with its reason in the side's `why`.
import { createHash } from 'node:crypto';
import { localDay } from './desk-env.mjs';
import { ROWS } from './config-schema.mjs';
import { KEPT_STATES } from './lever-registry.mjs';

export const VERSION = 1;
export const PAGE_DAYS = 7;
const DAY_MS = 86_400_000;

// ---- scrubbing ---------------------------------------------------------------------------------------
const EMAIL = '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}';
const FIELD_ID = 'customfield_\\d+';
// A home-relative path, or an absolute one of two segments or more, not inside a URL or a relative path.
const ABS_PATH = '(?<![\\w.:/~-])(?:~|/[\\w.@-]+)(?:/[\\w.@-]+)+/?';
const re = (src, flags = '') => new RegExp(src, flags);
export const scrub = (s) => s.replace(re(EMAIL, 'g'), 'an email address').replace(re(FIELD_ID, 'gi'), 'a Jira field').replace(re(ABS_PATH, 'g'), 'a file path');
const scrubAll = (x) => (typeof x === 'string' ? scrub(x)
  : Array.isArray(x) ? x.map(scrubAll)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, scrubAll(v)])) : x);

// ---- titles ------------------------------------------------------------------------------------------
const CC_PREFIX = /^[a-z][\w-]*(?:\([^)]*\))?!?:\s+/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A PR's outcome line from its ticket summary or title: no "type(scope): " prefix, no "#123", no
// ticket key, sentence case. Null when nothing is left.
export function plainTitle(text, ticket = null) {
  let s = String(text ?? '').trim().replace(/\s*\(#\d+\)\s*$/, '');
  const key = ticket ? re(`(^|\\s)${escapeRe(ticket)}\\b:?`, 'gi') : null;
  for (let was = null; was !== s;) {
    was = s;
    s = s.replace(CC_PREFIX, '').replace(/^#\d+\b[\s:–—-]*/, '');
    if (key) s = s.replace(key, '$1').trim();
    s = s.replace(/^[\s:–—-]+/, '');
  }
  s = s.replace(/\s{2,}/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : null;
}

const OFF = Object.freeze(['reverted', 'frozen', 'off']);
// A lever change in words: who did what to which lever.
function leverTitle(e) {
  const who = e.actor === 'ben' ? 'You' : 'desk';
  const name = e.levers?.length > 1 ? e.levers.join(', ') : e.lever ?? 'a lever';
  switch (e.kind) {
    case 'ramp': return `desk gave ${name} a larger share of tickets`;
    case 'freeze': return `${who} froze every lever trial`;
    case 'thaw': return `${who} let lever trials run again`;
    case 'row_change': return `${who} changed the levers setting`;
    case 'fp_reset': return `${name}'s code changed, so its count started again`;
    case 'evidence_incomplete': return `Evidence for ${name} was incomplete`;
    default:
      if (OFF.includes(e.to)) return `${who} turned ${name} off`;
      if (e.to === 'trial') return `${who} put ${name} ${OFF.includes(e.from) ? 'back ' : ''}into testing`;
      if (KEPT_STATES.includes(e.to)) return `${who} kept ${name}`;
      if (e.to === 'overridden') return `${who} set ${name} by hand`;
      return `${who} moved ${name} from ${e.from ?? 'an unrecorded state'} to ${e.to ?? 'an unrecorded state'}`;
  }
}

// ---- settings rows -----------------------------------------------------------------------------------
const ROW_TYPES = new Map(ROWS.map((r) => [`§${r.section} ${r.label}`, r.type]));
const COMMAND_TYPES = new Set(['command', 'preview-db', 'live-read']);
// Rows whose values name a person, an account or a secret, shown as what they are whatever they hold.
const SECRET_TYPES = new Set(['test-signin', 'signin-permissions', 'field-defaults', 'git-author', 'review-account', 'cloud-env']);

// What a settings value is, where it must not be shown: [description, reason] or null.
function hidden(item, type) {
  const s = String(item);
  if (re(EMAIL).test(s)) return [type === 'test-signin' ? 'the sign-in account' : 'an email address', 'email'];
  if (re(FIELD_ID, 'i').test(s)) return ['a Jira field', 'field_id'];
  if (COMMAND_TYPES.has(type) || s.includes('; desk runs: ')) return ['a command', 'command'];
  if (re(ABS_PATH).test(s) || /^~\//.test(s)) return ['a file path', 'path'];
  if (SECRET_TYPES.has(type)) return ['a value not shown', 'secret'];
  return null;
}
const items = (x) => (x ?? []).map((s) => String(s).trim()).filter((s) => s && !/^none$/i.test(s));
const sameItems = (a, b) => JSON.stringify(items(a)) === JSON.stringify(items(b));
const rowName = (row) => String(row).replace(/^§\w+\s+/, '');

// A settings row's values as shown: each hidden one replaced by its description, and the reasons.
function shownValues(type, from, to) {
  const reasons = new Set();
  const show = (xs) => (xs == null ? null : items(xs).map((x) => { const h = hidden(x, type); if (!h) return x; reasons.add(h[1]); return h[0]; }));
  return { was: show(from), now: show(to), ...(reasons.size ? { redacted: [...reasons].sort() } : {}) };
}

// The change log's config entries as settings entries, one per minute: each row edited in it once,
// with its first value, its last and how many edits, and a row that ends where it began left out.
function settingsEntries(config) {
  const byMinute = new Map();
  for (const e of [...config].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const minute = new Date(Date.parse(e.at)).toISOString().slice(0, 16);
    if (!byMinute.has(minute)) byMinute.set(minute, { at: e.at, day: e.day, rows: new Map() });
    const g = byMinute.get(minute);
    const k = `${e.repo}|${e.row}`;
    const had = g.rows.get(k);
    if (had) { had.to = e.to; had.edits += 1; } else g.rows.set(k, { repo: e.repo, row: e.row, from: e.from, to: e.to, edits: 1 });
  }
  return [...byMinute.values()].map((g) => {
    const rows = [...g.rows.values()].filter((r) => !sameItems(r.from, r.to))
      .map((r) => ({ repo: r.repo, row: rowName(r.row), edits: r.edits, ...shownValues(ROW_TYPES.get(r.row), r.from, r.to) }));
    if (!rows.length) return null;
    const repos = [...new Set(rows.map((r) => r.repo))].sort();
    const title = rows.length === 1 ? `${rows[0].row} changed` : `${rows.length} settings changed at once`;
    return {
      kind: 'settings', at: g.at, day: g.day, repo: repos.length === 1 ? repos[0] : `${repos.length} repos`, repos, title,
      edits: rows.reduce((n, r) => n + r.edits, 0), rows, before: null, after: null, why: { figures: 'a settings change has no before-and-after' },
    };
  }).filter(Boolean);
}

// ---- before and after --------------------------------------------------------------------------------
// One side of a change (desk-changes.mjs sideOf) as the page shows it: the tickets merged, the median $
// over those with a cost recorded, and the serious (P0) review findings per audited PR, with `why`
// naming the reason for each figure that is null. The after side of a change less than its window old
// is still filling in, and `final_on` says when it is final.
function side(s, { after, at, now, windowDays }) {
  if (!s) return null;
  const endMs = Date.parse(at) + windowDays * DAY_MS;
  const open = after && endMs > now;
  const none = open ? 'no ticket has finished since' : `no ticket merged in the ${windowDays} days ${after ? 'after' : 'before'}`;
  const why = {};
  if (s.median_usd == null) why.median_usd = s.accepted ? 'no merged ticket had its cost recorded' : none;
  if (s.p0 == null) why.p0 = s.accepted ? 'no merged PR was audited' : none;
  return {
    accepted: s.accepted ?? null, costed: s.costed ?? null, median_usd: s.median_usd ?? null, audited: s.audited ?? null, p0: s.p0 ?? null,
    ...(open ? { final_on: new Date(endMs).toISOString() } : {}), ...(Object.keys(why).length ? { why } : {}),
  };
}
const sides = (e, now) => {
  const o = { at: e.at, now, windowDays: e.window_days ?? PAGE_DAYS };
  return { before: side(e.before, { ...o, after: false }), after: side(e.after, { ...o, after: true }) };
};

// ---- the pages ---------------------------------------------------------------------------------------
const keyMs = (k) => Date.UTC(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, Number(k.slice(8, 10)));
const addDays = (k, n) => new Date(keyMs(k) + n * DAY_MS).toISOString().slice(0, 10);
const idOf = (e, what) => createHash('sha1').update(`${e.kind}|${e.repo}|${what}|${e.at}`).digest('hex').slice(0, 12);
const KINDS = Object.freeze(['lever', 'pr', 'settings', 'claude']);
const countsOf = (es) => Object.fromEntries([['all', es.length], ...KINDS.map((k) => [k, es.filter((e) => e.kind === k).length])]);

// Every change in `view` (levers-view.mjs buildView) as its pages, page 1 first: [{ v, generated_at, tz,
// window_days, page, pages, from_day, to_day, counts, totals, errors?, days: [{ day, counts, entries }] }],
// `counts` this page's or day's by kind and `totals` every page's, each day and its entries newest first.
export function changesSlices(view, { now = Date.now() } = {}) {
  const tz = view.tz;
  const log = view.panels?.change_log ?? {};
  const levers = view.panels?.changes ?? {};
  const fromLog = log.entries ?? [];
  const entries = [
    ...fromLog.filter((e) => e.kind === 'pr').map((e) => ({
      id: idOf(e, e.pr ?? e.sha), kind: 'pr', at: e.at, day: e.day, repo: e.repo,
      title: plainTitle(e.summary ?? e.title, e.ticket) ?? plainTitle(e.title, e.ticket) ?? (e.pr == null ? `A commit naming no PR` : `PR #${e.pr}`),
      ticket: e.ticket ?? null, pr: e.pr ?? null, ...(e.pr == null && e.sha ? { sha: e.sha.slice(0, 8) } : {}), pr_files: e.paths?.length ?? null, ...sides(e, now),
    })),
    ...fromLog.filter((e) => e.kind === 'claude').map((e) => ({
      id: idOf(e, e.to), kind: 'claude', at: e.at, day: e.day, repo: e.repo,
      title: `Claude Code ${String(e.from).replace(/\s*\(Claude Code\)$/, '')} to ${String(e.to).replace(/\s*\(Claude Code\)$/, '')}`, ticket: e.ticket ?? null, ...sides(e, now),
    })),
    ...settingsEntries(fromLog.filter((e) => e.kind === 'config')).map((e) => ({ id: idOf(e, e.rows.map((r) => `${r.repo}|${r.row}`).join(',')), ...e })),
    ...(levers.all ?? []).filter((e) => !Number.isNaN(Date.parse(e.at)) && !(e.kind === 'row_change' && sameItems([].concat(e.from ?? []), [].concat(e.to ?? []))))
      .map((e) => {
        const x = { kind: 'lever', at: e.at, repo: e.repo === '*' ? 'every repo' : e.repo };
        return {
          id: idOf(x, `${e.kind}|${e.lever ?? (e.levers ?? []).join(',')}`), ...x, day: localDay(Date.parse(e.at), tz), title: leverTitle(e),
          note: e.wording ?? e.reason ?? null, change: e.kind, lever: e.lever ?? null, levers: e.levers ?? (e.lever ? [e.lever] : []), from: e.from ?? null, to: e.to ?? null,
          ticket: e.ticket ?? null, eval_id: e.eval_id ?? null, before: null, after: null, why: { figures: 'a lever change is measured on its lever’s page' },
        };
      }),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? -1 : 1));

  const today = localDay(now, tz);
  const pageOf = (e) => { const age = Math.round((keyMs(today) - keyMs(e.day)) / DAY_MS); return age < 0 ? null : Math.floor(age / PAGE_DAYS) + 1; };
  const placed = entries.map((e) => [pageOf(e), e]).filter(([p]) => p != null);
  const pages = Math.max(1, ...placed.map(([p]) => p));
  const all = placed.map(([, e]) => e);
  const errors = [...(log.errors ?? []), ...(levers.errors ?? [])];
  return Array.from({ length: pages }, (_, i) => {
    const page = i + 1;
    const mine = placed.filter(([p]) => p === page).map(([, e]) => e);
    const days = [];
    for (const { day, ...e } of mine) {
      if (days.at(-1)?.day !== day) days.push({ day, entries: [] });
      days.at(-1).entries.push(e);
    }
    return scrubAll({
      v: VERSION, generated_at: view.generated_at, tz, window_days: PAGE_DAYS, page, pages,
      from_day: addDays(today, -(page * PAGE_DAYS - 1)), to_day: addDays(today, -(page - 1) * PAGE_DAYS),
      counts: countsOf(mine), totals: countsOf(all), ...(errors.length ? { errors } : {}),
      days: days.map((d) => ({ day: d.day, counts: countsOf(d.entries), entries: d.entries })),
    });
  });
}
