#!/usr/bin/env node
// The stop review: why worker sessions stopped, one class count against the window before, read from
// the stop rows every ended session leaves in <state>/workers/<key>.stops.jsonl (stop-row.mjs). The
// check-in digest carries it on the first page of each week (digest.mjs), and the merge backfill gives
// every merged PR a merge log line, so no merge goes unattributed.
//
//   stop-review.mjs [--since <n>d|<n>h]
//       each of this repo's batches' stop classes (archived batches included) in the last window
//       (7d unless given) against the one before.
//   stop-review.mjs backfill [--repo <owner/name>] [--limit <n>] [--dry-run]
//       for each PR GitHub shows merged (the newest <n>, 1000 unless given) that has no line in the
//       merge log at all, writes a `merged` line from GitHub's merged_by: `hand` where that login is
//       §1 GitHub handle, else `other`, dated when GitHub merged it. A PR with any line already gets
//       no second one.
import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { EXIT } from './batch-state.mjs';
import { allBatches } from './batches.mjs';
import { weekStart } from './day-keys.mjs';
import { ghMergedList } from './desk-q-eta.mjs';
import { withDirLock } from './dir-lock.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { logPath, readLog, record } from './merge-log.mjs';

// The classes a stop row carries (stop-row.mjs), in the order the review lists them.
const CLASSES = ['done', 'parked', 'handoff', 'killed', 'failed'];
const WEEK = { n: 7, unit: 'd' };

// Every stop row under state folder `state`, each with its ticket as `key` from its file's name; a torn
// line or an unreadable file gives none. gate-report.mjs reads them through this too.
export function readStopRows(state) {
  const dir = join(state, 'workers');
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith('.stops.jsonl')); } catch { return []; }
  return names.flatMap((n) => {
    const key = n.slice(0, -'.stops.jsonl'.length);
    return jsonlRows(join(dir, n)).map((v) => ({ ...v, key }));
  });
}

// `rows`' counts per class over [from, to) (ms), with `inferred` the rows whose class had no end marker
// to read from, and `total`.
export function classCounts(rows, from, to) {
  const c = Object.fromEntries(CLASSES.map((k) => [k, 0]));
  let total = 0; let inferred = 0;
  for (const r of rows) {
    const t = Date.parse(r.at);
    if (!(t >= from && t < to)) continue;
    total++;
    if (r.end_marker_inferred) inferred++;
    const k = String(r.class);
    c[k] = (c[k] ?? 0) + 1;
  }
  return { classes: c, total, inferred };
}

// `ms` moved back `k` windows of `since` ({ n, unit }): a day window keeps the local wall-clock time across
// a clock change, so a week back from Monday 08:00 is the Monday before at 08:00; an hour window is exact.
export function windowStart(ms, since = WEEK, k = 1) {
  if (since.unit === 'h') return ms - k * since.n * 3_600_000;
  const d = new Date(ms);
  d.setDate(d.getDate() - k * since.n);
  return d.getTime();
}

// The window of `since` ending at `now` against the one before it: { now, before } (classCounts), or
// null when neither holds a row.
export function compare(rows, { now = Date.now(), since = WEEK } = {}) {
  const start = windowStart(now, since);
  const cur = classCounts(rows, start, now);
  const prev = classCounts(rows, windowStart(now, since, 2), start);
  return cur.total || prev.total ? { now: cur, before: prev } : null;
}

const delta = (a, b) => (a === b ? 'same' : `${a > b ? '+' : ''}${a - b}`);
// One count this window against the one before: `- parked: 4 (week before 2, +2)`. The decider's settle
// counts (decider.mjs settleLines) are written the same way.
export const compareLine = (name, x, y, label = 'week before') => `- ${name}: ${x} (${label} ${y}, ${delta(x, y)})`;
// The review as lines, one per class either window holds (CLASSES first, then any other a row names),
// then the total and the stops whose class was inferred.
export function reviewLines(cmp, { label = 'week before' } = {}) {
  if (!cmp) return [];
  const { now: a, before: b } = cmp;
  const keys = [...CLASSES, ...Object.keys({ ...a.classes, ...b.classes }).filter((k) => !CLASSES.includes(k))];
  const line = (name, x, y) => compareLine(name, x, y, label);
  return [
    ...keys.filter((k) => a.classes[k] || b.classes[k]).map((k) => line(k, a.classes[k] ?? 0, b.classes[k] ?? 0)),
    line('all stops', a.total, b.total),
    ...(a.inferred || b.inferred ? [line('class inferred (no end marker)', a.inferred, b.inferred)] : []),
  ];
}

// The week a check-in slot ('YYYY-MM-DDTHH:MM', local) falls in, by its Monday's day key.
export const weekOf = (slotId) => weekStart(String(slotId).slice(0, 10));

// `--since` as a window, <n>d or <n>h: { n, unit }; null for anything else.
export function parseSince(s) {
  const m = /^([1-9][0-9]*)([dh])$/.exec(String(s ?? ''));
  return m ? { n: Number(m[1]), unit: m[2] } : null;
}

// ---- the merge backfill --------------------------------------------------
// The merger a backfilled line names: `hand` for the person's own login, `other` for anyone else or none.
export const backfillBy = (login, hand) => (login && hand && login.toLowerCase() === String(hand).toLowerCase() ? 'hand' : 'other');

// Writes a `merged` line for each of `prs` (GitHub's merged PRs: { number, headRefOid, mergedAt,
// mergedBy: { login } }) that has no line at all in the merge log at `path`, in repo `repo` (any case,
// as GitHub names repos), `hand` the person's GitHub login. The read and the writes hold one lock, so two
// backfills at once cannot both find a PR missing. `dryRun` writes nothing.
// -> { at, pr, by, merged_by } for each line written (or that would be), oldest first.
export function backfill({ repo, prs, hand, path = logPath(), dryRun = false }) {
  return withDirLock(`${path}.backfill.lock.d`, () => {
    const lower = String(repo).toLowerCase();
    const logged = new Set(readLog(path).filter((e) => String(e?.repo).toLowerCase() === lower).map((e) => String(e.pr)));
    const out = [];
    for (const p of [...prs].sort((x, y) => Date.parse(x.mergedAt ?? 0) - Date.parse(y.mergedAt ?? 0))) {
      const pr = String(p.number);
      if (logged.has(pr)) continue;
      logged.add(pr);
      const login = p.mergedBy?.login ? String(p.mergedBy.login) : null;
      const now = Number.isFinite(Date.parse(p.mergedAt)) ? Date.parse(p.mergedAt) : Date.now();
      const by = backfillBy(login, hand);
      if (!dryRun) record({ repo, pr, sha: p.headRefOid ?? null, by, event: 'merged', why: 'backfill', ...(login ? { mergedBy: login } : {}), now, path });
      out.push({ at: new Date(now).toISOString(), pr, by, merged_by: login });
    }
    return out;
  }, { waitMs: 60_000 });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
const usage = 'usage: stop-review.mjs [--since <n>d|<n>h] | backfill [--repo <owner/name>] [--limit <n>] [--dry-run]';
const die = (m) => { console.error(`stop-review: ${m}`); process.exit(EXIT.SHOW_PERSON); };
// What each subcommand runs, given its flags; '' with none named.
export const SUBCOMMANDS = {
  '': review,
  backfill({ repoFlag, limit, dry }) {
    let repo = repoFlag;
    if (!repo) { try { repo = E.ghRepo(); } catch (e) { die(`no --repo, and §0 GitHub repo could not be read (${e.message})`); } }
    if (limit != null && !/^[1-9][0-9]*$/.test(limit)) die(usage);
    let hand = null;
    try { hand = E.githubHandle(); } catch (e) { die(`§1 GitHub handle could not be read (${e.message}), so a merge by hand cannot be told from another`); }
    let prs;
    try { prs = ghMergedList(repo, { limit: limit ? Number(limit) : 1000, fields: 'number,headRefOid,mergedAt,mergedBy' }); } catch (e) { die(`GitHub's merged PRs could not be read (${e.message})`); }
    const out = backfill({ repo, prs, hand, dryRun: dry });
    for (const e of out) console.log(`${dry ? 'would record' : 'recorded'} ${repo}#${e.pr} merged ${e.at.slice(0, 10)} by ${e.by}${e.merged_by ? ` (GitHub: ${e.merged_by})` : ''}`);
    console.log(`${out.length} of ${prs.length} merged PR(s) ${dry ? 'would be' : 'were'} backfilled; ${prs.length - out.length} already in the merge log`);
    process.exit(EXIT.GO_ON);
  },
};
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? ''; };
  const dry = args.includes('--dry-run'); if (dry) args.splice(args.indexOf('--dry-run'), 1);
  const sinceArg = flag('--since'); const repoFlag = flag('--repo'); const limit = flag('--limit');
  if (args.length > 1 || !Object.hasOwn(SUBCOMMANDS, args[0] ?? '')) die(usage);
  SUBCOMMANDS[args[0] ?? '']({ sinceArg, repoFlag, limit, dry });
}

function review({ sinceArg }) {
  const since = sinceArg == null ? WEEK : parseSince(sinceArg);
  if (!since) die(usage);
  const window = sinceArg ?? '7d';
  const label = sinceArg == null ? 'week before' : `${sinceArg} before`;
  const slug = E.repoSlug();
  let any = false;
  for (const b of allBatches(slug)) {
    const lines = reviewLines(compare(readStopRows(b.state), { since }), { label });
    if (!lines.length) continue;
    any = true;
    console.log(`${slug}${b.name ? `, batch ${b.name}` : ''}: stops in the last ${window}`);
    for (const l of lines) console.log(l);
  }
  if (!any) console.log(`no stop rows in the last ${window} or the ${window} before`);
  process.exit(EXIT.GO_ON);
}
